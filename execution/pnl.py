"""Profit and loss: trades rebuilt from the broker's fills, daily P&L from the
equity history, and the statistics a trader looks at.

A trade is a round trip in one symbol: it opens when the position leaves
zero and closes when it returns to zero. Adds and partial exits belong to the
same trade (average entry, quantity-weighted average exit). Realised P&L is
booked on each exit; an open trade also carries unrealised P&L at the last
price. Pure functions: the server feeds them broker data.
"""

from __future__ import annotations

import math
from datetime import date, datetime


def _day(ts: str) -> str:
    return str(ts)[:10]


def _days(a: str, b: str) -> int:
    return (date.fromisoformat(b) - date.fromisoformat(a)).days


def build_trades(fills: list[dict], last_prices: dict[str, float] | None = None,
                 r_by_close: dict[tuple[str, str], float] | None = None,
                 initial_stops: dict[str, float] | None = None) -> list[dict]:
    """Round-trip trades from fills [{symbol, side, qty, price, time}], oldest first in the result."""
    last_prices, r_by_close, initial_stops = last_prices or {}, r_by_close or {}, initial_stops or {}
    trades, open_by = [], {}
    for f in sorted(fills, key=lambda x: x["time"]):
        sym, px = f["symbol"], float(f["price"])
        q = float(f["qty"]) * (1 if f["side"] == "buy" else -1)
        while abs(q) > 1e-9:
            t = open_by.get(sym)
            if t is None:   # a new trade, in the direction of this fill
                t = {"symbol": sym, "side": "long" if q > 0 else "short", "opened": f["time"], "closed": None,
                     "pos": 0.0, "entry_qty": 0.0, "entry_cost": 0.0, "exit_qty": 0.0, "exit_value": 0.0,
                     "realized": 0.0, "max_qty": 0.0, "fills": 0}
                open_by[sym] = t
                trades.append(t)
            sign = 1 if t["side"] == "long" else -1
            t["fills"] += 1
            if q * sign > 0:   # adding
                t["entry_qty"] += abs(q)
                t["entry_cost"] += abs(q) * px
                t["pos"] += q
                t["max_qty"] = max(t["max_qty"], abs(t["pos"]))
                q = 0
            else:              # reducing, possibly through zero
                avg = t["entry_cost"] / t["entry_qty"]
                closing = min(abs(q), abs(t["pos"]))
                t["realized"] += (px - avg) * closing * sign
                t["exit_qty"] += closing
                t["exit_value"] += closing * px
                t["pos"] -= closing * sign
                q += closing * sign
                if abs(t["pos"]) < 1e-9:
                    t["closed"] = f["time"]
                    del open_by[sym]
    out = []
    for t in trades:
        avg = t["entry_cost"] / t["entry_qty"] if t["entry_qty"] else None
        sign = 1 if t["side"] == "long" else -1
        last = last_prices.get(t["symbol"])
        remaining = abs(t["pos"])
        unreal = (last - avg) * remaining * sign if (t["closed"] is None and last and avg) else 0.0
        pnl = t["realized"] + unreal
        basis = (avg or 0) * t["max_qty"]
        end = _day(t["closed"]) if t["closed"] else date.today().isoformat()
        r = None
        if t["closed"]:
            r = r_by_close.get((t["symbol"], _day(t["closed"])))
        elif initial_stops.get(t["symbol"]) and avg:
            risk = abs(avg - initial_stops[t["symbol"]])
            if risk and last:
                r = round((last - avg) * sign / risk, 2)
        out.append({
            "symbol": t["symbol"], "side": t["side"], "status": "closed" if t["closed"] else "open",
            "opened": t["opened"], "closed": t["closed"], "days": _days(_day(t["opened"]), end),
            "qty": t["max_qty"], "open_qty": remaining, "entry": round(avg, 4) if avg else None,
            "exit": round(t["exit_value"] / t["exit_qty"], 4) if t["exit_qty"] else None, "last": last,
            "realized": round(t["realized"], 2), "unrealized": round(unreal, 2), "pnl": round(pnl, 2),
            "pnl_pct": round(pnl / basis * 100, 2) if basis else None, "r": r, "fills": t["fills"],
        })
    return out


def daily(history: list[dict]) -> list[dict]:
    """Daily equity and its change, from the first day the account had money."""
    rows = [h for h in history if h.get("equity")]
    out = []
    for i, h in enumerate(rows):
        prev = rows[i - 1]["equity"] if i else h["equity"]
        pnl = h["equity"] - prev
        out.append({"d": h["d"], "equity": round(h["equity"], 2), "pnl": round(pnl, 2),
                    "pct": round(pnl / prev * 100, 3) if prev else 0.0})
    return out


def _sum(xs):
    return round(sum(xs), 2)


def stats(trades: list[dict], days: list[dict], start_equity: float | None = None) -> dict:
    closed = [t for t in trades if t["status"] == "closed"]
    opened = [t for t in trades if t["status"] == "open"]
    wins = [t["pnl"] for t in closed if t["pnl"] > 0]
    losses = [t["pnl"] for t in closed if t["pnl"] <= 0]
    start = start_equity or (days[0]["equity"] - days[0]["pnl"] if days else None)
    equity = days[-1]["equity"] if days else None

    # Drawdown and risk-adjusted return from the daily equity curve.
    peak, max_dd, max_dd_pct = None, 0.0, 0.0
    for d in days:
        peak = d["equity"] if peak is None else max(peak, d["equity"])
        dd = peak - d["equity"]
        if dd > max_dd:
            max_dd, max_dd_pct = dd, dd / peak * 100
    rets = [d["pct"] / 100 for d in days[1:]]
    mean = sum(rets) / len(rets) if rets else 0.0
    sd = math.sqrt(sum((r - mean) ** 2 for r in rets) / (len(rets) - 1)) if len(rets) > 1 else 0.0
    downside = [r for r in rets if r < 0]
    dsd = math.sqrt(sum(r * r for r in downside) / len(downside)) if downside else 0.0
    trading_days = [d for d in days[1:] if abs(d["pnl"]) > 0.005]

    def side_summary(side):
        ts = [t for t in trades if t["side"] == side]
        c = [t for t in ts if t["status"] == "closed"]
        return {"trades": len(ts), "closed": len(c), "pnl": _sum(t["pnl"] for t in ts),
                "win_rate": round(len([t for t in c if t["pnl"] > 0]) / len(c) * 100, 1) if c else None}

    by_symbol = {}
    for t in trades:
        s = by_symbol.setdefault(t["symbol"], {"symbol": t["symbol"], "trades": 0, "realized": 0.0, "unrealized": 0.0, "pnl": 0.0})
        s["trades"] += 1
        s["realized"] = round(s["realized"] + t["realized"], 2)
        s["unrealized"] = round(s["unrealized"] + t["unrealized"], 2)
        s["pnl"] = round(s["pnl"] + t["pnl"], 2)

    rs = [t["r"] for t in closed if t["r"] is not None]
    return {
        "equity": equity, "start_equity": start,
        "total_pnl": round(equity - start, 2) if equity is not None and start else _sum(t["pnl"] for t in trades),
        "return_pct": round((equity - start) / start * 100, 2) if equity is not None and start else None,
        "realized": _sum(t["realized"] for t in trades), "unrealized": _sum(t["unrealized"] for t in opened),
        "trades": len(trades), "open_trades": len(opened), "closed_trades": len(closed),
        "wins": len(wins), "losses": len(losses),
        "win_rate": round(len(wins) / len(closed) * 100, 1) if closed else None,
        "avg_win": round(sum(wins) / len(wins), 2) if wins else None,
        "avg_loss": round(sum(losses) / len(losses), 2) if losses else None,
        "largest_win": max(wins) if wins else None, "largest_loss": min(losses) if losses else None,
        "profit_factor": round(sum(wins) / abs(sum(losses)), 2) if losses and sum(losses) else None,
        "expectancy": round(sum(t["pnl"] for t in closed) / len(closed), 2) if closed else None,
        "avg_r": round(sum(rs) / len(rs), 2) if rs else None,
        "avg_days": round(sum(t["days"] for t in closed) / len(closed), 1) if closed else None,
        "best_day": max(days[1:], key=lambda d: d["pnl"], default=None),
        "worst_day": min(days[1:], key=lambda d: d["pnl"], default=None),
        "up_days": len([d for d in trading_days if d["pnl"] > 0]), "down_days": len([d for d in trading_days if d["pnl"] < 0]),
        "max_drawdown": round(max_dd, 2), "max_drawdown_pct": round(max_dd_pct, 2),
        "current_drawdown_pct": round((peak - equity) / peak * 100, 2) if peak and equity is not None else None,
        "sharpe": round(mean / sd * math.sqrt(252), 2) if sd else None,
        "sortino": round(mean / dsd * math.sqrt(252), 2) if dsd else None,
        "volatility_pct": round(sd * math.sqrt(252) * 100, 2) if sd else None,
        "long": side_summary("long"), "short": side_summary("short"),
        "by_symbol": sorted(by_symbol.values(), key=lambda s: s["pnl"], reverse=True),
    }


def report(fills, history, last_prices, journal=None, initial_stops=None, benchmark=None) -> dict:
    """Everything the P&L page shows. ``benchmark``: [{d, c}] closes of an index to compare with."""
    r_by_close = {}
    for j in journal or []:
        if j.get("event") == "closed" and j.get("r") is not None:
            r_by_close[(j.get("symbol"), _day(j.get("at", "")))] = j["r"]
    trades = build_trades(fills, last_prices, r_by_close, initial_stops)
    days = daily(history)
    out = {"trades": list(reversed(trades)), "days": days, "stats": stats(trades, days),
           "as_of": datetime.now().isoformat(timespec="seconds")}
    if benchmark and days:
        first, last = days[0]["d"], days[-1]["d"]
        series = [b for b in benchmark if first <= b["d"] <= last]
        if len(series) >= 2:
            out["stats"]["benchmark"] = {"symbol": "SPY", "return_pct": round((series[-1]["c"] / series[0]["c"] - 1) * 100, 2)}
            base = days[0]["equity"]
            out["benchmark"] = [{"d": b["d"], "equity": round(base * b["c"] / series[0]["c"], 2)} for b in series]
    return out
