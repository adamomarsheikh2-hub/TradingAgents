"""HTTP API and page: start an analysis, follow its agents live, read the report.

    uvicorn server.app:app --host 0.0.0.0 --port $PORT

Starting a run (or cancelling orders) needs the 6-digit RUN_PIN set in the
environment: a public URL would otherwise let anyone spend the LLM key.
"""

import asyncio
import hmac
import json
import logging
import os
from datetime import date
from pathlib import Path

from fastapi import FastAPI, Header, HTTPException
from fastapi.responses import FileResponse, HTMLResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from tradingagents.default_config import DEFAULT_CONFIG

from .runs import ANALYST_KEYS, RunManager

logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"))

STATIC = Path(__file__).parent / "static"
app = FastAPI(title="TradingAgents", docs_url=None, redoc_url=None, openapi_url=None)
app.mount("/static", StaticFiles(directory=STATIC), name="static")


@app.middleware("http")
async def revalidate_static(request, call_next):
    """Browsers check the page's files on every load, so a deploy shows at once."""
    response = await call_next(request)
    if request.url.path == "/" or request.url.path.startswith("/static/"):
        response.headers["Cache-Control"] = "no-cache"
    return response


# Added last, so it runs first: nothing below is reachable without the site password.
from . import site_auth  # noqa: E402

app.middleware("http")(site_auth.guard)
app.get("/login", include_in_schema=False)(lambda: site_auth.page())
app.post("/login", include_in_schema=False)(site_auth.login)
app.get("/logout", include_in_schema=False)(site_auth.logout)

from .admin import router as admin_router  # noqa: E402

app.include_router(admin_router)

manager = RunManager()
autopilot = None


@app.on_event("startup")
def start_autopilot():
    """The nightly cycle runs in this process; it acts only when EXEC_AUTO=on."""
    global autopilot
    from .account_context import account_context
    from .autopilot import Autopilot

    manager.context_for = account_context   # every run is told the live account and how ratings execute
    autopilot = Autopilot(manager)
    autopilot.start()


@app.get("/api/autopilot")
def autopilot_status():
    return autopilot.status() if autopilot else {"enabled": False, "phase": "not started"}


class RunRequest(BaseModel):
    ticker: str
    trade_date: str | None = None
    analysts: list[str] | None = None


# The run PIN: six digits, set in Railway as RUN_PIN (APP_PASSWORD still works).
# Starting a run or cancelling orders needs it; with none set they are refused.
# Five wrong tries lock it for fifteen minutes, so six digits can't be guessed.
_PIN_FAILS: list[float] = []
PIN_TRIES, PIN_LOCK_SECONDS = 5, 15 * 60


def _pin() -> str:
    return (os.getenv("RUN_PIN") or os.getenv("APP_PASSWORD") or "").strip()


def _check_password(supplied: str | None, required: bool = False) -> None:
    import time

    expected = _pin()
    if not expected:
        if required:
            raise HTTPException(403, "No run PIN is set. Add RUN_PIN (6 digits) to the Railway variables.")
        return
    now = time.time()
    _PIN_FAILS[:] = [t for t in _PIN_FAILS if now - t < PIN_LOCK_SECONDS]
    if len(_PIN_FAILS) >= PIN_TRIES:
        wait = int(PIN_LOCK_SECONDS - (now - _PIN_FAILS[0])) // 60 + 1
        raise HTTPException(429, f"Too many wrong PINs. Try again in {wait} min.")
    if not hmac.compare_digest((supplied or "").strip().encode(), expected.encode()):
        _PIN_FAILS.append(now)
        left = PIN_TRIES - len(_PIN_FAILS)
        raise HTTPException(401, f"Wrong PIN. {left} tr{'y' if left == 1 else 'ies'} left before a 15-minute lock.")
    _PIN_FAILS.clear()


def _get_run(run_id: str):
    run = manager.runs.get(run_id)
    if run is None:
        raise HTTPException(404, "no such run")
    return run


@app.get("/", response_class=HTMLResponse)
def index():
    return (STATIC / "index.html").read_text(encoding="utf-8")


@app.get("/health")
def health():
    return {"ok": True}


@app.get("/api/config")
def config():
    from tradingagents import __version__

    from .runs import _vendor_overrides

    vendors = _vendor_overrides(DEFAULT_CONFIG.copy())
    return {
        "version": __version__,
        "data_vendors": vendors["data_vendors"],
        "tool_vendors": vendors["tool_vendors"],
        "max_debate_rounds": DEFAULT_CONFIG.get("max_debate_rounds"),
        "max_risk_rounds": DEFAULT_CONFIG.get("max_risk_discuss_rounds"),
        "provider": DEFAULT_CONFIG.get("llm_provider"),
        "quick_model": DEFAULT_CONFIG.get("quick_think_llm"),
        "deep_model": DEFAULT_CONFIG.get("deep_think_llm"),
        "analysts": list(ANALYST_KEYS),
        "password_required": True,          # starting a run always needs the PIN
        "pin_set": bool(_pin()),
        "today": date.today().isoformat(),
    }


@app.get("/api/runs")
def list_runs():
    runs = sorted(manager.runs.values(), key=lambda r: r.created, reverse=True)
    return [r.summary() for r in runs]


@app.get("/api/decisions")
def list_decisions():
    """Every finished run's final decision, newest first."""
    out = []
    for run in sorted(manager.runs.values(), key=lambda r: r.created, reverse=True):
        decision = next((e for e in reversed(run.events) if e["type"] == "decision"), None)
        if decision:
            chain = next((e for e in run.events if e["type"] == "chain_risk"), {})
            out.append({**run.summary(), "decision": decision.get("text", ""), "decided": decision["t"],
                        "chain_risk": chain.get("level", ""), "chain_signal": chain.get("signal", "")})
    return out


@app.get("/api/chain")
def chain(ticker: str, as_of: str | None = None, refresh: bool = False):
    """A traded ticker's supply-chain brief: members' moves, disruption and geopolitical
    headlines, and the mechanical alarm. Built on first request each day, then cached."""
    from tradingagents.dataflows.config import run_config
    from tradingagents.supplychain import chain_for
    from tradingagents.supplychain.scan import build_brief

    from .trading import market_today

    if chain_for(ticker) is None:
        raise HTTPException(404, f"no supply chain is mapped for {ticker}")
    day = as_of or market_today()
    try:
        date.fromisoformat(day)
    except ValueError as exc:
        raise HTTPException(400, "as_of must be YYYY-MM-DD") from exc
    with run_config(DEFAULT_CONFIG.copy()):
        return build_brief(ticker, day, refresh=refresh)


@app.get("/api/chains")
def chains():
    """Which tickers have a chain, and today's alarm where the scan has run."""
    import json as _json

    from tradingagents.dataflows.config import run_config
    from tradingagents.supplychain import CHAINS
    from tradingagents.supplychain.scan import cache_dir

    from .trading import market_today

    day = market_today()
    out = {}
    with run_config(DEFAULT_CONFIG.copy()):
        folder = cache_dir(day)
    for t, c in CHAINS.items():
        path = folder / f"brief_{t}.json"
        alarm = None
        if path.exists():
            try:
                alarm = _json.loads(path.read_text(encoding="utf-8")).get("alarm")
            except ValueError:
                alarm = None
        out[t] = {"members": len(c.members), "benchmark": c.benchmark, "tiers": c.tiers, "alarm": alarm}
    return {"date": day, "chains": out}


@app.post("/api/runs", status_code=201)
def start_run(body: RunRequest, x_app_password: str | None = Header(default=None)):
    _check_password(x_app_password, required=True)
    try:
        run = manager.start(body.ticker, body.trade_date or date.today().isoformat(), body.analysts)
    except RuntimeError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return run.summary()


@app.get("/api/runs/{run_id}")
def get_run(run_id: str):
    run = _get_run(run_id)
    return {**run.summary(), "events": run.events}


@app.get("/api/runs/{run_id}/events")
async def stream_events(run_id: str, since: int = 0,
                        last_event_id: str | None = Header(default=None)):
    """Server-sent events: every event from ``since`` on, then live ones until the run ends.

    A browser reconnecting sends Last-Event-ID, and resumes after it.
    """
    run = _get_run(run_id)
    if last_event_id and last_event_id.isdigit():
        since = int(last_event_id) + 1

    async def feed():
        index = since
        while True:
            events = await asyncio.to_thread(run.wait_for, index, 15.0)
            for event in events:
                yield f"id: {event['seq']}\ndata: {json.dumps(event, default=str)}\n\n"
            index += len(events)
            if not events:
                yield ": keep-alive\n\n"
            if run.status in ("done", "error") and index >= len(run.events):
                return

    return StreamingResponse(feed(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.get("/api/prices")
def prices(ticker: str, days: int = 160):
    """Daily bars up to today, for the charts: the run's date is marked client-side,
    so what happened after a decision shows to the right of it."""
    import math

    from tradingagents.dataflows.config import run_config
    from tradingagents.dataflows.vendors.yahoo.ohlcv import load_ohlcv

    with run_config(DEFAULT_CONFIG.copy()):
        try:
            df = load_ohlcv(ticker.strip().upper(), date.today().isoformat())
        except Exception as exc:   # no data, bad symbol, vendor down: the page shows an empty chart
            raise HTTPException(404, f"no prices for {ticker}: {exc}") from exc
    df = df.tail(max(20, min(days, 1000)))

    def num(v):
        return None if v is None or (isinstance(v, float) and math.isnan(v)) else round(float(v), 4)

    return [{"d": str(r["Date"])[:10], "o": num(r["Open"]), "h": num(r["High"]), "l": num(r["Low"]),
             "c": num(r["Close"]), "v": num(r.get("Volume"))} for _, r in df.iterrows()]


def _broker(pol):
    from .trading import make_broker

    try:
        return make_broker(pol)
    except Exception as exc:   # live locked, keys missing
        raise HTTPException(409, str(exc)) from exc


@app.get("/api/broker")
def broker_status():
    """Which broker the plan runs on, and whether it answers."""
    from execution import load_policy

    pol = load_policy()
    broker = _broker(pol)
    if not hasattr(broker, "status"):
        return {"broker": "local", "detail": "simulated paper book on disk; orders are journalled, not filled",
                "journal": broker.journal()[-30:]}
    try:
        return {**broker.status(), "journal": broker.journal()[-30:]}
    except Exception as exc:
        raise HTTPException(502, f"broker: {exc}") from exc


class CancelRequest(BaseModel):
    symbols: list[str] | None = None
    reason: str = "cancelled by hand"


@app.post("/api/orders/cancel-entries")
def cancel_entries(body: CancelRequest, x_app_password: str | None = Header(default=None)):
    """Cancel unfilled entry orders on the paper account (all, or the symbols given)."""
    from execution import load_policy

    _check_password(x_app_password, required=True)
    broker = _broker(load_policy())
    if not hasattr(broker, "cancel_entries"):
        raise HTTPException(409, "this broker keeps no working orders")
    try:
        return {"cancelled": broker.cancel_entries(body.symbols, body.reason)}
    except Exception as exc:
        raise HTTPException(502, f"broker: {exc}") from exc


@app.get("/api/equity")
def equity(period: str = "3M"):
    """Daily account equity, when the broker keeps a history (Alpaca does)."""
    from execution import load_policy

    broker = _broker(load_policy())
    if not hasattr(broker, "history"):
        return []
    try:
        return broker.history(period if period in ("1M", "3M", "6M", "1A") else "3M")
    except Exception as exc:
        raise HTTPException(502, f"broker: {exc}") from exc


@app.get("/api/pnl")
def pnl(period: str = "3M"):
    """Profit and loss: trades rebuilt from fills, daily P&L, stats, and SPY over the same days."""
    from execution import load_policy
    from execution.pnl import report

    broker = _broker(load_policy())
    if not hasattr(broker, "fills"):
        return {"available": False, "detail": "P&L needs the Alpaca broker (EXEC_BROKER=alpaca)."}
    try:
        account = broker.account()
        positions = broker.positions()
        fills = broker.fills()
        history = broker.history(period if period in ("1M", "3M", "6M", "1A") else "3M")
        journal = broker.journal()
    except Exception as exc:
        raise HTTPException(502, f"broker: {exc}") from exc
    spy = []
    try:
        from tradingagents.dataflows.config import run_config
        from tradingagents.dataflows.vendors.yahoo.ohlcv import load_ohlcv

        with run_config(DEFAULT_CONFIG.copy()):
            df = load_ohlcv("SPY", date.today().isoformat()).tail(300)
        spy = [{"d": str(r["Date"])[:10], "c": float(r["Close"])} for _, r in df.iterrows() if r["Close"] == r["Close"]]
    except Exception:   # no benchmark is a missing line, not a failed page
        spy = []
    from .trading import market_today

    today = market_today()   # the history ends at the last close; today's live equity is the latest point
    if account.equity and (not history or history[-1]["d"] < today):
        history = [*history, {"d": today, "equity": account.equity}]
    out = report(fills, history, {p["symbol"]: p["price"] for p in positions}, journal,
                 {p.ticker: p.initial_stop for p in account.positions}, spy)
    out["available"] = True
    out["exposure"] = {"gross": round(sum(p["value"] for p in positions), 2),
                       "net": round(sum(p["value"] * (1 if p["side"] == "long" else -1) for p in positions), 2),
                       "equity": account.equity}
    return out


@app.get("/api/quotes")
def quotes(tickers: str, days: int = 90):
    """Recent daily closes for several tickers at once: the watchlist and sparklines."""
    from tradingagents.dataflows.config import run_config
    from tradingagents.dataflows.vendors.yahoo.ohlcv import load_ohlcv

    out = {}
    with run_config(DEFAULT_CONFIG.copy()):
        for t in [t.strip().upper() for t in tickers.split(",") if t.strip()][:40]:
            try:
                df = load_ohlcv(t, date.today().isoformat()).tail(max(2, min(days, 400)))
                out[t] = [{"d": str(r["Date"])[:10], "c": round(float(r["Close"]), 4)} for _, r in df.iterrows() if r["Close"] == r["Close"]]
            except Exception:   # one bad symbol must not blank the rest
                out[t] = []
    return out


@app.get("/api/llm")
def llm_spend():
    """Model provider, prices, OpenRouter balance and the estimated cost per run."""
    from .billing import summary

    return summary(DEFAULT_CONFIG, list(manager.runs.values()))


@app.get("/api/policy")
def policy():
    from execution import load_policy

    return load_policy().to_dict()


@app.get("/api/plan")
def plan():
    """Today's plan from the latest decisions and the broker account. Viewing it
    sends nothing; the autopilot carries it out after the close."""
    from execution import load_policy

    from .trading import build_plan

    pol = load_policy()
    broker = _broker(pol)
    try:
        return build_plan(manager, pol, broker)
    except Exception as exc:   # bad keys, Alpaca down: say so on the page
        raise HTTPException(502, f"broker: {exc}") from exc


@app.get("/api/diag/news")
def diag_news(ticker: str = "NVDA", days: int = 7, x_app_password: str | None = Header(default=None)):
    """Fetch ticker news through the configured vendor chain, as the News Analyst would.

    Costs no LLM call, so it checks the news sources on the deployed service.
    """
    _check_password(x_app_password)
    from datetime import timedelta

    from tradingagents.dataflows.config import run_config
    from tradingagents.dataflows.router import get_vendor, route_to_vendor

    from .runs import _vendor_overrides

    config = _vendor_overrides(DEFAULT_CONFIG.copy())
    end = date.today()
    start = end - timedelta(days=max(1, min(days, 60)))
    with run_config(config):
        chain = get_vendor("news_data", "get_news")
        text = route_to_vendor("get_news", ticker.strip().upper(), start.isoformat(), end.isoformat())
    headlines = [line[4:] for line in text.splitlines() if line.startswith("### ")]
    return {"chain": chain, "window": [start.isoformat(), end.isoformat()],
            "source": "google_news" if "(Google News)" in text else "other",
            "articles": len(headlines), "headlines": headlines[:10], "head": text[:300]}


@app.get("/api/runs/{run_id}/report")
def report(run_id: str):
    run = _get_run(run_id)
    if not run.report_dir:
        raise HTTPException(404, "report not ready")
    page = Path(run.report_dir) / "complete_report.html"
    if not page.exists():
        raise HTTPException(404, "report not found")
    return FileResponse(page, media_type="text/html")
