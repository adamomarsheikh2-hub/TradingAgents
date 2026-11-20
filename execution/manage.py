"""Rules for a position already held: exit, trim, tighten the stop, hold, re-analyse.

Stops only ever move up. The broker holds the live stop order, so a gap
through it fills at the market; these rules decide where it should sit.
"""

from datetime import date

from .models import (
    EXIT,
    HOLD,
    MOVE_STOP,
    REANALYSE,
    TRIM,
    Action,
    Check,
    Decision,
    Market,
    Position,
)
from .policy import Policy


def _days(a: str, b: str) -> int:
    return (date.fromisoformat(b) - date.fromisoformat(a)).days


def review_position(pos: Position, market: Market, policy: Policy, decision: Decision | None = None) -> list[Action]:
    price, high = market.price, max(pos.high, market.high or market.price)
    r_now, r_high = pos.r_multiple(price), pos.r_multiple(high)
    held = _days(pos.opened, market.date)
    note = lambda rule, ok, detail: Check(rule, ok, detail)  # noqa: E731
    state = note("position", True, f"{pos.qty:g} @ {pos.avg_price:.2f}, stop {pos.stop:.2f}, {r_now:+.2f}R, {held} days")

    # 1. The stop traded: the position is gone, whatever else is true.
    if (market.low if market.low is not None else price) <= pos.stop:
        return [Action(EXIT, pos.ticker, f"Stop {pos.stop:.2f} traded: position closed at about {pos.r_multiple(pos.stop):+.2f}R",
                       pos.qty, {"type": "market", "side": "sell", "symbol": pos.ticker, "qty": pos.qty, "reason": "stop"}, [state])]

    # 2. A fresh call on the name overrides the plan.
    fresh = decision and (pos.last_analysis is None or decision.trade_date > pos.last_analysis)
    if fresh:
        rating = decision.rating.upper()
        if rating == "SELL":
            return [Action(EXIT, pos.ticker, f"New SELL call: exit at market ({r_now:+.2f}R)", pos.qty,
                           {"type": "market", "side": "sell", "symbol": pos.ticker, "qty": pos.qty, "reason": "sell rating"}, [state])]
        if rating == "UNDERWEIGHT":
            qty = max(1, int(pos.qty // 2))
            return [Action(TRIM, pos.ticker, f"New UNDERWEIGHT call: sell half ({qty})", qty,
                           {"type": "market", "side": "sell", "symbol": pos.ticker, "qty": qty, "reason": "underweight rating"}, [state])]

    actions: list[Action] = []
    # 3. Target reached: bank part, let the rest trail.
    if pos.target and high >= pos.target and not pos.scaled_out:
        qty = max(1, int(pos.qty * policy.scale_out_pct / 100))
        actions.append(Action(TRIM, pos.ticker, f"Target {pos.target:.2f} reached: sell {qty} ({policy.scale_out_pct:g}%), trail the rest", qty,
                              {"type": "market", "side": "sell", "symbol": pos.ticker, "qty": qty, "reason": "target"}, [state]))

    # 4. Tighten the stop: breakeven at +1R, then an ATR trail under the high.
    new_stop = pos.stop
    why = ""
    if r_high >= policy.breakeven_at_r and new_stop < pos.avg_price:
        new_stop, why = pos.avg_price, f"breakeven after +{r_high:.2f}R"
    if market.atr and (new_stop >= pos.avg_price or pos.scaled_out):
        trail = high - policy.trail_atr * market.atr
        if trail > new_stop:
            new_stop, why = trail, f"trail {policy.trail_atr:g} ATR under the high {high:.2f}"
    if new_stop > pos.stop + 1e-6 and new_stop < price:
        actions.append(Action(MOVE_STOP, pos.ticker, f"Raise stop {pos.stop:.2f} → {new_stop:.2f} ({why})", 0,
                              {"type": "replace_stop", "symbol": pos.ticker, "stop": round(new_stop, 2)}, [state]))

    # 5. Time stop: a trade that has gone nowhere is capital doing nothing.
    if held >= policy.max_holding_days and r_now < policy.time_stop_min_r and not actions:
        return [Action(EXIT, pos.ticker, f"Time stop: {held} days held at {r_now:+.2f}R (needs {policy.time_stop_min_r:g}R by day {policy.max_holding_days})",
                       pos.qty, {"type": "market", "side": "sell", "symbol": pos.ticker, "qty": pos.qty, "reason": "time stop"}, [state])]

    # 6. Fresh eyes: re-run the agents on a schedule, or after a big move.
    since = _days(pos.last_analysis, market.date) if pos.last_analysis else held
    moved = abs(price - (pos.last_analysis_price or pos.avg_price)) / market.atr if market.atr else 0
    if since >= policy.reanalyse_every_days or moved >= policy.reanalyse_move_atr:
        reason = f"{since} days since last analysis" if since >= policy.reanalyse_every_days else f"moved {moved:.1f} ATR since last analysis"
        actions.append(Action(REANALYSE, pos.ticker, f"Re-analyse: {reason}", 0, None, [state]))

    if not any(a.kind in (TRIM, MOVE_STOP) for a in actions):
        actions.insert(0, Action(HOLD, pos.ticker, f"Hold: {r_now:+.2f}R, stop {pos.stop:.2f}" + (f", target {pos.target:.2f}" if pos.target else ""), 0, None, [state]))
    return actions
