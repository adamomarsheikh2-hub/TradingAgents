"""The autopilot: every trading day after the close, with no one pressing a button.

  1. sync the broker (fills, closed trades, stale entries)
  2. work out today's analysis queue from the rules
  3. scan every traded ticker's supply chain (prices, disruption headlines,
     geopolitics); tickers whose chain raised an alarm move to the front
  4. run those analyses, one after another
  5. rebuild the plan with the fresh decisions and send its orders

EXEC_AUTO=on turns it on; EXEC_AUTO_TIME (New York time, default 16:30) sets
when. A cycle interrupted by a restart resumes the same evening. Live trading
stays locked in the broker layer whatever happens here.
"""

import json
import logging
import os
import threading
import time
from datetime import date, datetime, timedelta

from execution import load_policy
from execution.execute import execute_plan

from execution.guard import guard_reasons

from .trading import MARKET_TZ, build_plan, earnings_dates, execution_dir, make_broker, markets_for

logger = logging.getLogger(__name__)
MAX_ATTEMPTS = 3          # per day, so a broken broker can't loop all night
RUN_TIMEOUT = 75 * 60     # one analysis, seconds


class Autopilot:
    def __init__(self, manager, env=None, now=None, sleep=time.sleep, state_path=None):
        self.manager = manager
        self.env = os.environ if env is None else env
        self.now = now or (lambda: datetime.now(MARKET_TZ))
        self.sleep = sleep
        self.state_path = state_path or execution_dir() / "autopilot.json"
        self.lock = threading.Lock()
        self.phase = "idle"
        self.limit_hit = False   # the Claude plan's usage limit was hit during this cycle

    # ---------------------------------------------------------------- config
    @property
    def enabled(self) -> bool:
        return str(self.env.get("EXEC_AUTO", "")).lower() in ("1", "on", "yes", "true")

    @property
    def run_at(self) -> tuple[int, int]:
        hh, mm = str(self.env.get("EXEC_AUTO_TIME") or "16:30").split(":")
        return int(hh), int(mm)

    # ----------------------------------------------------------------- state
    def state(self) -> dict:
        try:
            return json.loads(self.state_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {"last_done": None, "attempts": {}, "log": [], "last_summary": None}

    def _save(self, s: dict) -> None:
        self.state_path.parent.mkdir(parents=True, exist_ok=True)
        self.state_path.write_text(json.dumps(s, indent=2, default=str), encoding="utf-8")

    def log(self, msg: str, **data) -> None:
        s = self.state()
        s["log"] = (s["log"] + [{"at": self.now().isoformat(timespec="seconds"), "msg": msg, **data}])[-300:]
        self._save(s)
        logger.info("autopilot: %s", msg)

    def next_run(self) -> str | None:
        if not self.enabled:
            return None
        now, (hh, mm) = self.now(), self.run_at
        day = now
        for _ in range(8):
            slot = day.replace(hour=hh, minute=mm, second=0, microsecond=0)
            if slot.weekday() < 5 and (slot > now or (slot.date() == now.date() and self.state().get("last_done") != now.date().isoformat())):
                return max(slot, now).isoformat(timespec="minutes")
            day = (day + timedelta(days=1)).replace(hour=0, minute=0)
        return None

    def status(self) -> dict:
        s = self.state()
        return {"enabled": self.enabled, "run_at": "{:02d}:{:02d} New York".format(*self.run_at), "phase": self.phase,
                "next_run": self.next_run(), "last_done": s.get("last_done"), "last_summary": s.get("last_summary"),
                "log": s.get("log", [])[-60:]}

    # ------------------------------------------------------------------ loop
    def due(self) -> bool:
        now, (hh, mm) = self.now(), self.run_at
        s = self.state()
        today = now.date().isoformat()
        return (self.enabled and now.weekday() < 5 and (now.hour, now.minute) >= (hh, mm)
                and s.get("last_done") != today and s.get("attempts", {}).get(today, 0) < MAX_ATTEMPTS)

    def run_now(self) -> str | None:
        """EXEC_RUN_NOW=YYYY-MM-DD: one extra cycle for that market date, started at once.

        It runs once (marked before it starts) and leaves ``last_done`` alone, so the
        normal cycle at EXEC_AUTO_TIME still runs. Inert once used."""
        day = str(self.env.get("EXEC_RUN_NOW") or "").strip()
        try:
            date.fromisoformat(day)
        except ValueError:
            return None
        if not self.enabled or day > self.now().date().isoformat() or self.state().get("run_now_done") == day:
            return None
        return day

    def start(self) -> None:
        threading.Thread(target=self._loop, name="autopilot", daemon=True).start()

    def _loop(self) -> None:
        while True:
            try:
                extra = self.run_now()
                if extra:
                    self.cycle(extra)
                elif self.due():
                    self.cycle()
                elif self.guard_due():
                    self.guard()
            except Exception as exc:   # never let the thread die
                logger.exception("autopilot cycle failed")
                self.log(f"cycle failed: {type(exc).__name__}: {exc}")
            self.sleep(60)

    # ----------------------------------------------------------------- cycle
    def cycle(self, day: str | None = None) -> dict:
        """One cycle. ``day`` set = an extra run-now cycle for that market date."""
        if not self.lock.acquire(blocking=False):
            return {}
        self._extra = day is not None
        try:
            today = day or self.now().date().isoformat()
            self.limit_hit = False
            s = self.state()
            if self._extra:
                s["run_now_done"] = today   # one shot, even if it fails
            else:
                s.setdefault("attempts", {})[today] = s.get("attempts", {}).get(today, 0) + 1
            self._save(s)
            policy = load_policy(self.env)
            broker = make_broker(policy)

            if hasattr(broker, "is_trading_day") and not broker.is_trading_day(today):
                self.log(f"{today}: market closed today, nothing to do")
                return self._finish(today, {"skipped": "market holiday"})

            self.phase = "syncing"
            self.log(f"{today}: cycle started ({policy.broker}, {policy.mode})")
            if hasattr(broker, "sync"):
                broker.sync(entry_ttl_days=policy.entry_ttl_days)

            self.phase = "planning"
            queue = build_plan(self.manager, policy, broker, today)["analyse"]
            self.log(f"analysis queue: {', '.join(queue) or 'empty'}")

            self.phase = "scanning supply chains"
            alarms = self._scan_chains([*policy.watchlist, *queue], today)
            if alarms:
                rank = {"ALERT": 0, "WATCH": 1, "CALM": 2}
                queue = sorted(queue, key=lambda t: rank.get(alarms.get(t, "CALM"), 2))
                loud = [f"{t} {a}" for t, a in alarms.items() if a != "CALM"]
                self.log(f"supply chains scanned ({len(alarms)}): {', '.join(loud) or 'all calm'}"
                         + (f"; queue now {', '.join(queue)}" if loud and queue else ""))

            analysed = []
            for i, ticker in enumerate(queue):
                self.phase = f"analysing {ticker}"
                rating = self._analyse(ticker, today)
                analysed.append({"ticker": ticker, "rating": rating})
                if self.limit_hit:
                    rest = queue[i + 1:]
                    self.log("Claude usage limit reached: analyses paused until the next cycle"
                             + (f" ({', '.join(rest)} wait)" if rest else ""))
                    break

            self.phase = "executing"
            plan = build_plan(self.manager, policy, broker, today)
            results = execute_plan(broker, plan)
            if policy.guard_entries:   # nothing new goes in right before earnings
                try:
                    self.guard(today, checks=("earnings",))
                except Exception as exc:
                    self.log(f"guard failed: {type(exc).__name__}: {exc}")
            for r in results:
                self.log(f"{r['kind']} {r['symbol']}: {r['status']}", detail=r["detail"] if isinstance(r["detail"], str) else r["detail"].get("event"))
            # Only now mark the names as freshly analysed, so today's calls were acted on first.
            if hasattr(broker, "note_analysis"):
                for a in analysed:
                    if a["rating"] and a["ticker"] in plan["prices"]:
                        broker.note_analysis(a["ticker"], today, plan["prices"][a["ticker"]])
            summary = {"date": today, "analysed": analysed, "orders": results,
                       "actions": [{"kind": a["kind"], "ticker": a["ticker"], "summary": a["summary"]} for a in plan["actions"]],
                       "equity": plan["account"]["equity"]}
            return self._finish(today, summary)
        finally:
            self.phase = "idle"
            self.lock.release()

    # ----------------------------------------------------------- entry guard
    def guard_due(self) -> bool:
        """Market hours on a weekday, every EXEC_GUARD_EVERY_MIN minutes, never during a cycle."""
        policy = load_policy(self.env)
        now = self.now()
        if not (self.enabled and policy.guard_entries and now.weekday() < 5 and (9, 30) <= (now.hour, now.minute) < (16, 0)):
            return False
        if self.lock.locked():
            return False
        last = getattr(self, "_guard_at", None)
        return last is None or (now - last).total_seconds() >= policy.guard_every_min * 60

    def guard(self, today: str | None = None, checks=("move", "earnings")) -> list[str]:
        """Cancel waiting entries whose stock gapped or moved hard, or reports earnings soon."""
        self._guard_at = self.now()
        policy = load_policy(self.env)
        broker = make_broker(policy)
        if not hasattr(broker, "working_entries"):
            return []
        working = broker.working_entries()
        if not working:
            return []
        today = today or self.now().date().isoformat()
        symbols = list(working)
        quotes = broker.quotes(symbols) if "move" in checks and hasattr(broker, "quotes") else {}
        atrs = {t: m.atr for t, m in markets_for(symbols, policy, today)[0].items()} if quotes else {}
        reasons = guard_reasons(working, quotes, atrs, earnings_dates(symbols, today), policy, today, checks)
        cancelled = []
        for sym, why in reasons.items():
            if broker.cancel_entries([sym], reason=f"guard: {why}"):
                cancelled.append(sym)
                self.log(f"guard cancelled {sym} entry: {why}")
        return cancelled

    def _finish(self, today: str, summary: dict) -> dict:
        s = self.state()
        if not getattr(self, "_extra", False):
            s["last_done"] = today
        s["last_summary"] = summary
        self._save(s)
        self.log(f"{today}: {'extra run-now ' if getattr(self, '_extra', False) else ''}cycle done")
        return summary

    def _scan_chains(self, tickers, today: str) -> dict[str, str]:
        """Today's chain briefs, cached for the analyses that follow; alarms by ticker."""
        try:
            from tradingagents.supplychain.scan import warm

            return warm(list(dict.fromkeys(tickers)), today)
        except Exception as exc:   # the scan is background: the cycle goes on without it
            self.log(f"supply-chain scan failed: {type(exc).__name__}: {exc}")
            return {}

    def _analyse(self, ticker: str, today: str) -> str | None:
        deadline = time.monotonic() + RUN_TIMEOUT
        while True:   # someone may be running an analysis by hand: wait for it
            try:
                run = self.manager.start(ticker, today, None)
                break
            except RuntimeError:
                if time.monotonic() > deadline:
                    self.log(f"{ticker}: gave up waiting for a free slot")
                    return None
                self.sleep(20)
            except ValueError as exc:
                self.log(f"{ticker}: cannot analyse: {exc}")
                return None
        self.log(f"{ticker}: analysis started ({run.id})")
        while run.status in ("queued", "running"):
            if time.monotonic() > deadline:
                self.log(f"{ticker}: analysis still running after {RUN_TIMEOUT // 60} min; moving on")
                return None
            self.sleep(15)
        self.log(f"{ticker}: {run.status}" + (f" · {run.rating}" if run.rating else f" · {run.error}"))
        from tradingagents.llm_clients.claude_code_client import is_usage_limit

        if is_usage_limit(run.error):
            self.limit_hit = True
        return run.rating
