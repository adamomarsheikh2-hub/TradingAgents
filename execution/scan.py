"""The daily scan: one ordered plan for the day.

1. Every open position is reviewed (exit, trim, tighten, hold, re-analyse).
2. Every fresh decision on a name not held is checked for entry. Entries are
   taken in order of reward : risk, each one counted against the caps before
   the next is checked, so together they can never breach a limit. An entry
   order still working from an earlier day counts against the caps too, and is
   kept (today's call agrees), replaced (new levels or size) or cancelled
   (today's call no longer enters).
3. The analysis queue for today: positions due a re-analysis first, then
   watchlist names with no fresh decision, up to the daily budget.

The plan is advice to the broker layer; nothing here sends an order.
"""

from dataclasses import replace

from .levels import levels_for
from .manage import review_position
from .models import (
    CANCEL,
    ENTER,
    HOLD,
    ORDER,
    REANALYSE,
    WORKING,
    Account,
    Action,
    Decision,
    Market,
    Position,
)
from .policy import Policy
from .rules import direction_of, evaluate_entry


def _working_position(w: dict, today: str) -> Position:
    """An unfilled entry, held in the plan's simulation so it uses up the caps."""
    stop = w.get("stop") or w["limit"]
    return Position(w["symbol"], w["qty"], w["limit"], stop, w.get("target"), stop, w.get("placed") or today, side=w["direction"])


def _same_order(order: dict, w: dict) -> bool:
    """Whether today's entry is, for practical purposes, the order already working."""
    def close(a, b, tol):
        return a is None or b is None or abs(a - b) <= tol * max(abs(b), 1e-9)
    return (order["direction"] == w["direction"] and close(order["qty"], w["qty"], 0.05)
            and close(order["entry"]["price"], w["limit"], 0.005) and close(order["stop_loss"], w.get("stop"), 0.005)
            and close(order["take_profit"], w.get("target"), 0.005))


def daily_plan(account: Account, decisions: dict[str, Decision], markets: dict[str, Market], policy: Policy, today: str,
               working: dict[str, dict] | None = None, sector_of: dict[str, str] | None = None,
               trend: str | None = None) -> dict:
    """``working``: unfilled entry orders by symbol (direction, qty, limit, stop, target, placed).
    ``sector_of``: ticker -> sector, for the sector cap."""
    actions, queue = [], []
    working = {t: w for t, w in (working or {}).items() if not account.position(t)}

    for pos in account.positions:
        market = markets.get(pos.ticker)
        if not market:
            continue
        try:
            reviewed = review_position(pos, market, policy, decisions.get(pos.ticker))
        except Exception as exc:   # one broken record must not stop the whole plan
            reviewed = [Action(HOLD, pos.ticker, f"Hold: could not review ({type(exc).__name__}: {exc})", 0, None, [])]
        for action in reviewed:
            actions.append(action)
            if action.kind == REANALYSE:
                queue.append(pos.ticker)

    # Entries, best reward : risk first, each counted against the caps. Working
    # entries already hold their share of the caps until they are re-decided.
    def rr(d: Decision) -> float:
        m = markets.get(d.ticker)
        direction, _ = direction_of(d.rating, policy)
        if not m or not direction:
            return 0
        lv, _ = levels_for(d.text, direction, m.price, m.atr, policy)
        if not (lv.entry and lv.stop and lv.target) or lv.entry == lv.stop:
            return 0
        return (lv.target - lv.entry) / (lv.entry - lv.stop)   # same sign either side

    sim = replace(account, positions=list(account.positions))
    if working:   # the broker's figure already has the working orders' reservations taken out
        sim.buying_power = max(account.buying_power, account.equity * policy.leverage_cap - account.gross_exposure)
    held = {t: _working_position(w, today) for t, w in working.items()}
    for p in held.values():
        sim.positions.append(p)
        sim.buying_power -= p.qty * p.avg_price

    def release(t):
        p = held.pop(t, None)
        if p:
            sim.positions.remove(p)
            sim.buying_power += p.qty * p.avg_price

    def hold(t, w):
        held[t] = _working_position(w, today)
        sim.positions.append(held[t])
        sim.buying_power -= w["qty"] * w["limit"]

    def describe(w):
        return f"{'Buy' if w['direction'] == 'long' else 'Short'} {w['qty']:g} {w['symbol']} at {w['limit']:.2f} limit"

    for d in sorted((d for t, d in decisions.items() if not account.position(t)), key=rr, reverse=True):
        market = markets.get(d.ticker)
        if not market:
            continue
        w = working.get(d.ticker)
        if w:
            release(d.ticker)
        action = evaluate_entry(d, market, sim, policy, sector_of, trend=trend)
        stale = any(c.rule == "decision is fresh" and not c.ok for c in action.checks)
        if w and action.kind == ENTER and _same_order(action.order, w):
            hold(d.ticker, w)
            action = Action(WORKING, d.ticker, f"Keep working: {describe(w)} (today's call agrees)", w["qty"], dict(w), action.checks)
        elif w and action.kind == ENTER:
            action.order["replace"] = True
            action = Action(ENTER, d.ticker, f"Replace working order with: {action.summary}", action.qty, action.order, action.checks)
        elif w and stale:
            hold(d.ticker, w)
            action = Action(WORKING, d.ticker, f"Working: {describe(w)} (awaiting today's analysis)", w["qty"], dict(w), action.checks)
        elif w:
            failed = ", ".join(c.rule for c in action.checks if not c.ok)
            action = Action(CANCEL, d.ticker, f"Cancel working order ({describe(w)}): today's call does not enter ({failed})", 0,
                            {"type": "cancel_entry", "symbol": d.ticker, "reason": f"today's call does not enter: {failed}"}, action.checks)
        actions.append(action)
        if action.kind == ENTER:
            o = action.order
            sim.positions.append(Position(d.ticker, o["qty"], o["entry"]["price"], o["stop_loss"], o["take_profit"], o["stop_loss"], today,
                                          side=o["direction"]))
            sim.buying_power -= o["value"]
        if action.kind != ENTER and stale:
            queue.append(d.ticker)

    # Working entries with no decision at all are left working, and still counted.
    for t, w in working.items():
        if t not in decisions:
            actions.append(Action(WORKING, t, f"Working: {describe(w)} (no decision on record)", w["qty"], dict(w), []))

    for t in policy.watchlist:
        if t not in decisions and t not in queue:
            queue.append(t)
    actions.sort(key=lambda a: ORDER[a.kind])
    seen, ordered = set(), []
    for t in queue:
        if t not in seen:
            seen.add(t)
            ordered.append(t)
    return {
        "date": today,
        "mode": policy.mode,
        "actions": [a.to_dict() for a in actions],
        "analyse": ordered[: policy.max_analyses_per_day],
        "analyse_later": ordered[policy.max_analyses_per_day:],
        "trend": trend,
        "exposure": {
            "equity": account.equity, "gross_before": round(account.gross_exposure, 2),
            "net_after": round(sum(p.sign * p.qty * p.avg_price for p in sim.positions), 2),
            "net_cap": policy.max_net_exposure_pct, "per_sector_cap": policy.max_per_sector,
            "gross_after": round(sim.gross_exposure, 2), "leverage_after": round(sim.gross_exposure / account.equity, 3) if account.equity else None,
            "leverage_cap": policy.leverage_cap, "positions_after": len(sim.positions),
        },
    }
