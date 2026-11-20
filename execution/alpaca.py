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

import requests

from .models import Account, Position

PAPER_URL = "https://paper-api.alpaca.markets"
PREFIX = "ta-"   # client order ids this system placed


class AlpacaError(RuntimeError):
    pass


def _f(v) -> float:
    return float(v) if v not in (None, "") else 0.0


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
                "market_open": clock.get("is_open"), "next_open": clock.get("next_open")}

    def is_trading_day(self, day: str) -> bool:
        """Whether the US market opens on ``day`` (weekends and holidays don't)."""
        return any(d.get("date") == day for d in (self._call("GET", "/v2/calendar", params={"start": day, "end": day}) or []))

    def open_orders(self, symbol: str | None = None) -> list[dict]:
        params = {"status": "open", "nested": "false", "limit": 500}
        if symbol:
            params["symbols"] = symbol
        return self._call("GET", "/v2/orders", params=params) or []

    def account(self) -> Account:
        a = self._call("GET", "/v2/account")
        held = self._call("GET", "/v2/positions") or []
        s = self.sync(held)
        equity = _f(a.get("equity"))
        positions = []
        for p in held:
            sym, meta = p["symbol"], s["positions"].get(p["symbol"], {})
            avg = _f(p.get("avg_entry_price"))
            stop = self._live_stop(sym) or meta.get("stop") or avg * 0.9
            positions.append(Position(
                ticker=sym, qty=_f(p.get("qty")), avg_price=avg, stop=stop, target=meta.get("target"),
                initial_stop=meta.get("initial_stop", stop), opened=meta.get("opened", date.today().isoformat()),
                high=max(meta.get("high", 0.0), _f(p.get("current_price"))), scaled_out=meta.get("scaled_out", False),
                last_analysis=meta.get("last_analysis"), last_analysis_price=meta.get("last_analysis_price")))
        return Account(equity=equity, cash=_f(a.get("cash")), buying_power=_f(a.get("buying_power")),
                       peak_equity=max(s.get("peak_equity") or equity, equity), day_start_equity=_f(a.get("last_equity")) or equity,
                       positions=positions, recent_r=s["recent_r"], halted=s["halted"])

    def _live_stop(self, symbol: str) -> float | None:
        stops = [o for o in self.open_orders(symbol) if o.get("side") == "sell" and o.get("type") in ("stop", "stop_limit")]
        return _f(stops[0]["stop_price"]) if stops else None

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
                exit_px = self._last_exit_price(sym)
                if exit_px and meta.get("avg_price") and meta.get("initial_stop") is not None:
                    risk = max(1e-9, meta["avg_price"] - meta["initial_stop"])
                    r = round((exit_px - meta["avg_price"]) / risk, 2)
                    s["recent_r"] = (s["recent_r"] + [r])[-50:]
                    self._log(s, {"event": "closed", "symbol": sym, "exit": exit_px, "r": r})
                del s["positions"][sym]
        # A pending entry that filled.
        for sym, p in now.items():
            meta = s["positions"].setdefault(sym, {"opened": date.today().isoformat()})
            if not meta.get("filled"):
                meta.update(filled=True, avg_price=_f(p.get("avg_entry_price")))
                meta.setdefault("initial_stop", meta.get("stop"))
            meta["high"] = max(meta.get("high", 0.0), _f(p.get("current_price")))
        # Entries left unfilled too long are cancelled.
        cutoff = datetime.now(UTC) - timedelta(days=entry_ttl_days)
        for o in self.open_orders():
            placed = datetime.fromisoformat(o["created_at"].replace("Z", "+00:00"))
            if o.get("side") == "buy" and str(o.get("client_order_id", "")).startswith(PREFIX) and placed < cutoff:
                self._call("DELETE", f"/v2/orders/{o['id']}")
                s["positions"].pop(o["symbol"], None) if o["symbol"] not in now else None
                self._log(s, {"event": "cancelled stale entry", "symbol": o["symbol"], "order": o["id"]})
        a = self._call("GET", "/v2/account")
        s["peak_equity"] = max(s.get("peak_equity") or 0, _f(a.get("equity")))
        self._save(s)
        return s

    def _last_exit_price(self, symbol: str) -> float | None:
        orders = self._call("GET", "/v2/orders", params={"status": "closed", "symbols": symbol, "limit": 20, "direction": "desc"}) or []
        sells = [o for o in orders if o.get("side") == "sell" and o.get("filled_avg_price")]
        return _f(sells[0]["filled_avg_price"]) if sells else None

    def note_analysis(self, symbol: str, day: str, price: float) -> None:
        s = self._state()
        if symbol in s["positions"]:
            s["positions"][symbol].update(last_analysis=day, last_analysis_price=price)
            self._save(s)

    # --------------------------------------------------------------- orders
    def _cancel_symbol(self, symbol: str) -> int:
        n = 0
        for o in self.open_orders(symbol):
            self._call("DELETE", f"/v2/orders/{o['id']}")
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
            sym = order["symbol"]
            body = {"symbol": sym, "qty": str(int(order["qty"])), "side": "buy", "type": "limit", "time_in_force": "gtc",
                    "limit_price": f"{order['entry']['price']:.2f}", "order_class": "bracket",
                    "take_profit": {"limit_price": f"{order['take_profit']:.2f}"},
                    "stop_loss": {"stop_price": f"{order['stop_loss']:.2f}"},
                    "client_order_id": f"{PREFIX}{sym}-{int(time.time())}"}
            res = self._call("POST", "/v2/orders", json=body)
            s["positions"][sym] = {"opened": date.today().isoformat(), "stop": order["stop_loss"], "initial_stop": order["stop_loss"],
                                   "target": order["take_profit"], "entry_order": res["id"], "filled": False}
            entry = self._log(s, {"event": "entry placed", "symbol": sym, "order": res["id"], "qty": body["qty"],
                                  "limit": body["limit_price"], "stop": order["stop_loss"], "target": order["take_profit"]})
        elif kind == "market" and order.get("side") == "sell":
            sym, qty = order["symbol"], int(order["qty"])
            held = next((p for p in (self._call("GET", "/v2/positions") or []) if p["symbol"] == sym), None)
            if not held:
                entry = self._log(s, {"event": "nothing to sell", "symbol": sym, "reason": order.get("reason")})
                self._save(s)
                return entry
            have = int(_f(held["qty"]))
            meta = s["positions"].get(sym, {})
            self._cancel_symbol(sym)
            qty = min(qty, have)
            res = self._call("POST", "/v2/orders", json={"symbol": sym, "qty": str(qty), "side": "sell", "type": "market",
                                                        "time_in_force": "day", "client_order_id": f"{PREFIX}{sym}-x{int(time.time())}"})
            rest = have - qty
            if rest > 0:   # re-protect what is left: the stop, plus the target unless we just took it
                stop = meta.get("stop") or _f(held["avg_entry_price"]) * 0.9
                target = None if order.get("reason") == "target" else meta.get("target")
                self._protect(sym, rest, stop, target)
                if order.get("reason") == "target":
                    meta["scaled_out"] = True
            entry = self._log(s, {"event": "sell placed", "symbol": sym, "qty": qty, "reason": order.get("reason"), "order": res["id"], "left": rest})
        elif kind == "replace_stop":
            sym, new = order["symbol"], float(order["stop"])
            stops = [o for o in self.open_orders(sym) if o.get("side") == "sell" and o.get("type") in ("stop", "stop_limit")]
            if stops:
                res = self._call("PATCH", f"/v2/orders/{stops[0]['id']}", json={"stop_price": f"{new:.2f}"})
                oid = res["id"]
            else:
                held = next((p for p in (self._call("GET", "/v2/positions") or []) if p["symbol"] == sym), None)
                if not held:
                    entry = self._log(s, {"event": "no position for stop", "symbol": sym})
                    self._save(s)
                    return entry
                oid = self._protect(sym, int(_f(held["qty"])), new, None)
            s["positions"].setdefault(sym, {})["stop"] = new
            entry = self._log(s, {"event": "stop raised", "symbol": sym, "stop": new, "order": oid})
        else:
            raise AlpacaError(f"Unsupported order: {order}")
        self._save(s)
        return entry

    def _protect(self, symbol: str, qty: int, stop: float, target: float | None) -> str:
        if target:
            body = {"symbol": symbol, "qty": str(qty), "side": "sell", "type": "limit", "time_in_force": "gtc", "order_class": "oco",
                    "take_profit": {"limit_price": f"{target:.2f}"}, "stop_loss": {"stop_price": f"{stop:.2f}"}}
        else:
            body = {"symbol": symbol, "qty": str(qty), "side": "sell", "type": "stop", "time_in_force": "gtc", "stop_price": f"{stop:.2f}"}
        return self._call("POST", "/v2/orders", json=body)["id"]
