"""Alpaca adapter, paper endpoint only.

Alpaca holds the money, the positions and the protective orders: a bracket
entry carries its stop and take-profit, so they work even when this service is
down. This adapter keeps a small book of its own (state.json) for what Alpaca
does not store: each position's initial stop (one R), the day it opened, its
high since entry, the equity peak, and the R of closed trades.

Keys come from ALPACA_API_KEY_ID and ALPACA_API_SECRET_KEY.
"""

import json
import time
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import requests

from .models import Account, Position

PAPER_URL = "https://paper-api.alpaca.markets"
DATA_URL = "https://data.alpaca.markets"
MARKET_TZ = ZoneInfo("America/New_York")
PREFIX = "ta-"   # client order ids this system placed
# Order states that can still fill; "held" is a bracket's waiting stop leg.
LIVE = {"new", "accepted", "held", "partially_filled", "pending_new", "accepted_for_bidding",
        "pending_replace", "calculated", "done_for_day"}


class AlpacaError(RuntimeError):
    pass


def _f(v) -> float:
    return float(v) if v not in (None, "") else 0.0


def _side(position: dict) -> str:
    """long or short: Alpaca reports a short with side "short" and a negative qty."""
    if position.get("side") in ("long", "short"):
        return position["side"]
    return "short" if _f(position.get("qty")) < 0 else "long"


def _best(previous, current: float, side: str) -> float:
    """The best price since entry: the highest for a long, the lowest for a short."""
    if not previous:
        return current
    return max(previous, current) if side == "long" else min(previous, current)


def is_entry(order: dict) -> bool:
    """An entry this system placed (closing orders carry "-x" in their id)."""
    cid = str(order.get("client_order_id", ""))
    return cid.startswith(PREFIX) and "-x" not in cid


class AlpacaBroker:
    def __init__(self, key: str, secret: str, state_path: str | Path, base_url: str = PAPER_URL, session=None):
        if not key or not secret:
            raise AlpacaError("Set ALPACA_API_KEY_ID and ALPACA_API_SECRET_KEY to use the Alpaca broker.")
        if base_url != PAPER_URL:
            raise AlpacaError("Only Alpaca paper trading is enabled; live trading stays locked.")
        self.base = base_url
        self.state_path = Path(state_path)
        self.http = session or requests.Session()
        self.http.headers.update({"APCA-API-KEY-ID": key, "APCA-API-SECRET-KEY": secret})

    # ------------------------------------------------------------- transport
    def _call(self, method: str, path: str, **kw):
        res = self.http.request(method, self.base + path, timeout=20, **kw)
        if res.status_code >= 400:
            try:
                msg = res.json().get("message", res.text)
            except ValueError:
                msg = res.text
            raise AlpacaError(f"{method} {path}: {res.status_code} {msg}")
        return res.json() if res.content else None

    # ----------------------------------------------------------------- state
    def _state(self) -> dict:
        if self.state_path.exists():
            return json.loads(self.state_path.read_text(encoding="utf-8"))
        return {"positions": {}, "peak_equity": None, "recent_r": [], "halted": False, "journal": []}

    def _save(self, s: dict) -> None:
        self.state_path.parent.mkdir(parents=True, exist_ok=True)
        self.state_path.write_text(json.dumps(s, indent=2), encoding="utf-8")

    def _log(self, s: dict, entry: dict) -> dict:
        entry = {"at": datetime.now(UTC).isoformat(timespec="seconds"), **entry}
        s["journal"] = (s["journal"] + [entry])[-500:]
        return entry

    # --------------------------------------------------------------- reading
    def status(self) -> dict:
        a = self._call("GET", "/v2/account")
        clock = self._call("GET", "/v2/clock")
        return {"broker": "alpaca-paper", "account_status": a.get("status"), "equity": _f(a.get("equity")),
                "buying_power": _f(a.get("buying_power")), "trading_blocked": a.get("trading_blocked"),
                "pattern_day_trader": a.get("pattern_day_trader"), "multiplier": a.get("multiplier"),
                "market_open": clock.get("is_open"), "next_open": clock.get("next_open"),
                "last_equity": _f(a.get("last_equity")), "positions": self.positions(), "orders": self.orders()}

    def positions(self) -> list[dict]:
        """Open positions as the dashboard shows them."""
        out = []
        for p in self._call("GET", "/v2/positions") or []:
            out.append({"symbol": p["symbol"], "side": _side(p), "qty": abs(_f(p.get("qty"))),
                        "avg": _f(p.get("avg_entry_price")), "price": _f(p.get("current_price")),
                        "value": abs(_f(p.get("market_value"))), "pl": _f(p.get("unrealized_pl")),
                        "pl_pct": _f(p.get("unrealized_plpc")) * 100, "day_pct": _f(p.get("change_today")) * 100})
        return out

    def orders(self) -> list[dict]:
        """Live orders, with the legs of a bracket flattened out (held stop legs included)."""
        return [{"symbol": o.get("symbol"), "side": o.get("side"), "type": o.get("type"),
                 "qty": _f(o.get("qty")), "limit": _f(o.get("limit_price")) or None,
                 "stop": _f(o.get("stop_price")) or None, "status": o.get("status"),
                 "created": o.get("created_at"), "entry": is_entry(o)} for o in self.open_orders()]

    def fills(self, days: int = 365) -> list[dict]:
        """Every fill in the window, oldest first: {symbol, side (buy|sell), qty, price, time}."""
        after = (datetime.now(UTC) - timedelta(days=days)).isoformat(timespec="seconds")
        out, token = [], None
        for _ in range(50):   # 100 a page; 5,000 fills is plenty for a paper account
            params = {"direction": "asc", "page_size": 100, "after": after}
            if token:
                params["page_token"] = token
            page = self._call("GET", "/v2/account/activities/FILL", params=params) or []
            for a in page:
                out.append({"symbol": a["symbol"], "side": "buy" if a.get("side") == "buy" else "sell",
                            "qty": abs(_f(a.get("qty"))), "price": _f(a.get("price")),
                            "time": a.get("transaction_time"), "order": a.get("order_id")})
            if len(page) < 100:
                break
            token = page[-1]["id"]
        return out

    def history(self, period: str = "3M") -> list[dict]:
        """Daily equity from Alpaca's portfolio history."""
        h = self._call("GET", "/v2/account/portfolio/history", params={"period": period, "timeframe": "1D"}) or {}
        return [{"d": datetime.fromtimestamp(t, MARKET_TZ).date().isoformat(), "equity": e}
                for t, e in zip(h.get("timestamp") or [], h.get("equity") or [], strict=False) if e is not None]

    def quotes(self, symbols) -> dict[str, dict]:
        """Last price and previous close per symbol, from Alpaca's free (IEX) data feed."""
        symbols = sorted({s.upper() for s in symbols})
        if not symbols:
            return {}
        res = self.http.get(DATA_URL + "/v2/stocks/snapshots", params={"symbols": ",".join(symbols), "feed": "iex"}, timeout=20)
        if res.status_code >= 400:
            raise AlpacaError(f"Alpaca data {res.status_code}: {res.text[:200]}")
        out = {}
        for sym, snap in (res.json() or {}).items():
            last = _f((snap.get("latestTrade") or {}).get("p")) or _f((snap.get("dailyBar") or {}).get("c"))
            prev = _f((snap.get("prevDailyBar") or {}).get("c"))
            if last and prev:
                out[sym] = {"last": last, "prev_close": prev}
        return out

    def is_trading_day(self, day: str) -> bool:
        """Whether the US market opens on ``day`` (weekends and holidays don't)."""
        return any(d.get("date") == day for d in (self._call("GET", "/v2/calendar", params={"start": day, "end": day}) or []))

    def open_orders(self, symbol: str | None = None) -> list[dict]:
        """Every live order, the legs of a filled bracket included.

        A filled bracket's stop leg waits in Alpaca's "held" state and is not
        listed under status=open, nor is it nested under its parent once the
        parent has filled. So ask for recent orders of every status, roll the
        legs out, and keep the live ones. Without this a position's stop is
        invisible: moving it failed, and the page showed none.
        """
        params = {"status": "all", "nested": "true", "limit": 500, "direction": "desc",
                  "after": (datetime.now(UTC) - timedelta(days=120)).isoformat(timespec="seconds")}
        if symbol:
            params["symbols"] = symbol
        out, seen = [], set()
        for o in self._call("GET", "/v2/orders", params=params) or []:
            for x in [o, *(o.get("legs") or [])]:
                if x.get("id") in seen:
                    continue
                seen.add(x.get("id"))
                if x.get("status", "new") in LIVE and (not symbol or x.get("symbol", symbol) == symbol):
                    out.append(x)
        return out

    def working_entries(self) -> dict[str, dict]:
        """This system's unfilled entry orders by symbol, with their stop and target legs."""
        out = {}
        for o in self._call("GET", "/v2/orders", params={"status": "open", "nested": "true", "limit": 500}) or []:
            if not is_entry(o):
                continue
            legs = o.get("legs") or []
            stop = next((_f(leg.get("stop_price")) for leg in legs if leg.get("type") in ("stop", "stop_limit")), None)
            target = next((_f(leg.get("limit_price")) for leg in legs if leg.get("type") == "limit"), None)
            placed = datetime.fromisoformat(o["created_at"].replace("Z", "+00:00")).astimezone(MARKET_TZ).date().isoformat()
            out[o["symbol"]] = {"id": o["id"], "symbol": o["symbol"], "direction": "long" if o.get("side") == "buy" else "short",
                                "qty": abs(_f(o.get("qty"))), "limit": _f(o.get("limit_price")) or None,
                                "stop": stop, "target": target, "placed": placed}
        return out

    def account(self) -> Account:
        a = self._call("GET", "/v2/account")
        held = self._call("GET", "/v2/positions") or []
        s = self.sync(held)
        equity = _f(a.get("equity"))
        positions = []
        for p in held:
            sym, meta = p["symbol"], s["positions"].get(p["symbol"], {})
            side = _side(p)
            avg = _f(p.get("avg_entry_price"))
            stop = self._live_stop(sym, side) or meta.get("stop") or avg * (0.9 if side == "long" else 1.1)
            positions.append(Position(
                ticker=sym, qty=abs(_f(p.get("qty"))), avg_price=avg, stop=stop, target=meta.get("target"),
                initial_stop=meta.get("initial_stop") or stop, opened=meta.get("opened", date.today().isoformat()),
                high=_best(meta.get("high"), _f(p.get("current_price")), side), scaled_out=meta.get("scaled_out", False),
                last_analysis=meta.get("last_analysis"), last_analysis_price=meta.get("last_analysis_price"), side=side))
        return Account(equity=equity, cash=_f(a.get("cash")), buying_power=_f(a.get("buying_power")),
                       peak_equity=max(s.get("peak_equity") or equity, equity), day_start_equity=_f(a.get("last_equity")) or equity,
                       positions=positions, recent_r=s["recent_r"], halted=s["halted"])

    def _live_stop(self, symbol: str, side: str = "long") -> float | None:
        """The protective stop order's price: a sell stop under a long, a buy stop over a short."""
        close = "sell" if side == "long" else "buy"
        stops = [o for o in self.open_orders(symbol) if o.get("side") == close and o.get("type") in ("stop", "stop_limit")]
        return _f(stops[0]["stop_price"]) if stops else None

    def can_short(self, symbol: str) -> tuple[bool, str]:
        """Whether Alpaca will lend the shares: shortable and easy to borrow."""
        a = self._call("GET", f"/v2/assets/{symbol}")
        if not a.get("shortable"):
            return False, "not shortable at Alpaca"
        if not a.get("easy_to_borrow"):
            return False, "hard to borrow"
        return True, "shortable, easy to borrow"

    def _sessions_since(self, day: str) -> int:
        """Trading sessions completed after ``day`` (today counts once it has closed)."""
        now = datetime.now(MARKET_TZ)
        today = now.date().isoformat()
        start = (date.fromisoformat(day) + timedelta(days=1)).isoformat()
        if start > today:
            return 0
        days = [d["date"] for d in (self._call("GET", "/v2/calendar", params={"start": start, "end": today}) or [])]
        return sum(1 for d in days if d < today or (d == today and now.hour >= 16))

    def journal(self) -> list[dict]:
        return self._state()["journal"]

    # --------------------------------------------------------------- syncing
    def sync(self, held: list[dict] | None = None, entry_ttl_days: int = 3) -> dict:
        """Reconcile the local book with Alpaca: new fills, closed positions, stale entries, the peak."""
        s = self._state()
        held = held if held is not None else (self._call("GET", "/v2/positions") or [])
        now = {p["symbol"]: p for p in held}
        # A position that has gone: record its result in R.
        for sym, meta in list(s["positions"].items()):
            if sym not in now and meta.get("filled"):
                sign = 1 if meta.get("side", "long") == "long" else -1
                exit_px = self._last_exit_price(sym, meta.get("side", "long"))
                if exit_px and meta.get("avg_price") and meta.get("initial_stop") is not None:
                    risk = max(1e-9, (meta["avg_price"] - meta["initial_stop"]) * sign)
                    r = round((exit_px - meta["avg_price"]) * sign / risk, 2)
                    s["recent_r"] = (s["recent_r"] + [r])[-50:]
                    self._log(s, {"event": "closed", "symbol": sym, "exit": exit_px, "r": r})
                del s["positions"][sym]
        # A pending entry that filled.
        for sym, p in now.items():
            meta = s["positions"].setdefault(sym, {"opened": date.today().isoformat()})
            meta["side"] = _side(p)
            if not meta.get("filled"):
                meta.update(filled=True, avg_price=_f(p.get("avg_entry_price")))
                meta.setdefault("initial_stop", meta.get("stop"))
            meta["high"] = _best(meta.get("high"), _f(p.get("current_price")), meta["side"])
        # Entries left unfilled for entry_ttl_days trading sessions are cancelled.
        for o in self.open_orders():
            placed = datetime.fromisoformat(o["created_at"].replace("Z", "+00:00")).astimezone(MARKET_TZ).date().isoformat()
            if is_entry(o) and self._sessions_since(placed) >= entry_ttl_days:
                self._call("DELETE", f"/v2/orders/{o['id']}")
                s["positions"].pop(o["symbol"], None) if o["symbol"] not in now else None
                self._log(s, {"event": "cancelled stale entry", "symbol": o["symbol"], "order": o["id"]})
        a = self._call("GET", "/v2/account")
        s["peak_equity"] = max(s.get("peak_equity") or 0, _f(a.get("equity")))
        self._save(s)
        return s

    def _last_exit_price(self, symbol: str, side: str = "long") -> float | None:
        close = "sell" if side == "long" else "buy"
        orders = self._call("GET", "/v2/orders", params={"status": "closed", "symbols": symbol, "limit": 20, "direction": "desc"}) or []
        fills = [o for o in orders if o.get("side") == close and o.get("filled_avg_price")]
        return _f(fills[0]["filled_avg_price"]) if fills else None

    def note_analysis(self, symbol: str, day: str, price: float) -> None:
        s = self._state()
        if symbol in s["positions"]:
            s["positions"][symbol].update(last_analysis=day, last_analysis_price=price)
            self._save(s)

    # --------------------------------------------------------------- orders
    def cancel_entries(self, symbols=None, reason: str = "cancelled") -> list[str]:
        """Cancel this system's unfilled entry orders (their stop and target legs go with them).

        ``symbols`` limits it to those names; None cancels every working entry.
        Positions already held and their protective orders are left alone.
        """
        wanted = {s.upper() for s in symbols} if symbols else None
        held = {p["symbol"] for p in (self._call("GET", "/v2/positions") or [])}
        s = self._state()
        done = []
        for o in self.open_orders():
            if not is_entry(o) or (wanted is not None and o["symbol"] not in wanted):
                continue
            self._call("DELETE", f"/v2/orders/{o['id']}")
            if o["symbol"] not in held:
                s["positions"].pop(o["symbol"], None)
            self._log(s, {"event": "cancelled entry", "symbol": o["symbol"], "order": o["id"], "reason": reason})
            done.append(o["symbol"])
        self._save(s)
        return done

    def _cancel_symbol(self, symbol: str) -> int:
        n = 0
        for o in self.open_orders(symbol):
            try:
                self._call("DELETE", f"/v2/orders/{o['id']}")
            except AlpacaError:   # a leg cancelled with its sibling is already gone
                continue
            n += 1
        if n:   # Alpaca releases the reserved shares asynchronously
            for _ in range(10):
                if not self.open_orders(symbol):
                    break
                time.sleep(0.3)
        return n

    def submit(self, order: dict) -> dict:
        kind = order.get("type")
        s = self._state()
        if kind == "bracket":
            sym, side = order["symbol"], order.get("side", "buy")
            body = {"symbol": sym, "qty": str(int(order["qty"])), "side": side, "type": "limit", "time_in_force": "gtc",
                    "limit_price": f"{order['entry']['price']:.2f}", "order_class": "bracket",
                    "take_profit": {"limit_price": f"{order['take_profit']:.2f}"},
                    "stop_loss": {"stop_price": f"{order['stop_loss']:.2f}"},
                    "client_order_id": f"{PREFIX}{sym}-{int(time.time())}"}
            res = self._call("POST", "/v2/orders", json=body)
            s["positions"][sym] = {"opened": date.today().isoformat(), "stop": order["stop_loss"], "initial_stop": order["stop_loss"],
                                   "target": order["take_profit"], "entry_order": res["id"], "filled": False,
                                   "side": "long" if side == "buy" else "short"}
            entry = self._log(s, {"event": "long entry placed" if side == "buy" else "short entry placed", "symbol": sym, "order": res["id"], "qty": body["qty"],
                                  "limit": body["limit_price"], "stop": order["stop_loss"], "target": order["take_profit"]})
        elif kind == "market" and order.get("side") in ("sell", "buy"):
            sym, qty = order["symbol"], int(order["qty"])
            held = next((p for p in (self._call("GET", "/v2/positions") or []) if p["symbol"] == sym), None)
            if not held:
                entry = self._log(s, {"event": "nothing to close", "symbol": sym, "reason": order.get("reason")})
                self._save(s)
                return entry
            side = _side(held)
            close = "sell" if side == "long" else "buy"
            have = int(abs(_f(held["qty"])))
            meta = s["positions"].get(sym, {})
            self._cancel_symbol(sym)
            qty = min(qty, have)
            res = self._call("POST", "/v2/orders", json={"symbol": sym, "qty": str(qty), "side": close, "type": "market",
                                                        "time_in_force": "day", "client_order_id": f"{PREFIX}{sym}-x{int(time.time())}"})
            rest = have - qty
            if rest > 0:   # re-protect what is left: the stop, plus the target unless we just took it
                avg = _f(held["avg_entry_price"])
                stop = meta.get("stop") or avg * (0.9 if side == "long" else 1.1)
                target = None if order.get("reason") == "target" else meta.get("target")
                self._protect(sym, rest, stop, target, close)
                if order.get("reason") == "target":
                    meta["scaled_out"] = True
            entry = self._log(s, {"event": f"{'sell' if close == 'sell' else 'cover'} placed", "symbol": sym, "qty": qty,
                                  "reason": order.get("reason"), "order": res["id"], "left": rest})
        elif kind == "replace_stop":
            sym, new = order["symbol"], float(order["stop"])
            held = next((p for p in (self._call("GET", "/v2/positions") or []) if p["symbol"] == sym), None)
            close = "buy" if held and _side(held) == "short" else "sell"
            stops = [o for o in self.open_orders(sym) if o.get("side") == close and o.get("type") in ("stop", "stop_limit")]
            if stops:
                res = self._call("PATCH", f"/v2/orders/{stops[0]['id']}", json={"stop_price": f"{new:.2f}"})
                oid = res["id"]
            else:
                if not held:
                    entry = self._log(s, {"event": "no position for stop", "symbol": sym})
                    self._save(s)
                    return entry
                oid = self._protect(sym, int(abs(_f(held["qty"]))), new, None, close)
            s["positions"].setdefault(sym, {})["stop"] = new
            entry = self._log(s, {"event": "stop moved", "symbol": sym, "stop": new, "order": oid})
        else:
            raise AlpacaError(f"Unsupported order: {order}")
        self._save(s)
        return entry

    def _protect(self, symbol: str, qty: int, stop: float, target: float | None, side: str = "sell") -> str:
        """Protect a position: ``side`` is the closing side, sell for a long, buy for a short."""
        if target:
            body = {"symbol": symbol, "qty": str(qty), "side": side, "type": "limit", "time_in_force": "gtc", "order_class": "oco",
                    "take_profit": {"limit_price": f"{target:.2f}"}, "stop_loss": {"stop_price": f"{stop:.2f}"}}
        else:
            body = {"symbol": symbol, "qty": str(qty), "side": side, "type": "stop", "time_in_force": "gtc", "stop_price": f"{stop:.2f}"}
        return self._call("POST", "/v2/orders", json=body)["id"]
