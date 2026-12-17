"""Rules for a position already held, long or short: exit, trim, tighten the stop, hold, re-analyse.

Stops only ever tighten: up for a long, down for a short. The broker holds the
live stop order, so a gap through it fills at the market; these rules decide
where it should sit.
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

# A new call against the position: the one that closes it, the one that halves it.
AGAINST = {"long": ("SELL", "UNDERWEIGHT"), "short": ("BUY", "OVERWEIGHT")}


def _days(a: str, b: str) -> int:
    return (date.fromisoformat(b) - date.fromisoformat(a)).days


def review_position(pos: Position, market: Market, policy: Policy, decision: Decision | None = None) -> list[Action]:
    s, price = pos.sign, market.price
    long = s > 0
    close_side = "sell" if long else "buy"
    # The best price since entry: the high for a long, the low for a short.
    today_best = (market.high if long else market.low) or price
    best = max(pos.high or today_best, today_best) if long else min(pos.high or today_best, today_best)
    r_now, r_best = pos.r_multiple(price), pos.r_multiple(best)
    held = _days(pos.opened, market.date)
    note = lambda rule, ok, detail: Check(rule, ok, detail)  # noqa: E731
    state = note("position", True, f"{pos.side} {pos.qty:g} @ {pos.avg_price:.2f}, stop {pos.stop:.2f}, {r_now:+.2f}R, {held} days")
    close = lambda qty, reason: {"type": "market", "side": close_side, "symbol": pos.ticker, "qty": qty, "reason": reason, "direction": pos.side}  # noqa: E731

    # 1. The stop traded: the position is gone, whatever else is true.
    worst = (market.low if long else market.high)
    worst = price if worst is None else worst
    if (worst - pos.stop) * s <= 0:
        return [Action(EXIT, pos.ticker, f"Stop {pos.stop:.2f} traded: position closed at about {pos.r_multiple(pos.stop):+.2f}R",
                       pos.qty, close(pos.qty, "stop"), [state])]

    # 2. A fresh call against the position overrides the plan.
    fresh = decision and (pos.last_analysis is None or decision.trade_date > pos.last_analysis)
    if fresh:
        rating = decision.rating.upper()
        full, half = AGAINST[pos.side]
        if rating == full:
            return [Action(EXIT, pos.ticker, f"New {rating} call against the {pos.side}: close at market ({r_now:+.2f}R)", pos.qty,
                           close(pos.qty, f"{rating.lower()} rating"), [state])]
        if rating == half:
            # One mild call against is often noise: trim only when the call before it
            # was against the position too, so flip-flopping ratings don't whittle it away.
            if (decision.previous_rating or "").upper() not in (full, half):
                state = note("confirm", True, f"first {rating} against the {pos.side}; trims if the next analysis agrees")
            else:
                qty = max(1, int(pos.qty // 2))
                if (pos.qty - qty) * price < policy.min_trade_value:   # no remnant too small to matter
                    return [Action(EXIT, pos.ticker, f"{rating} again against the {pos.side}: close it all (half would leave under ${policy.min_trade_value:,.0f})",
                                   pos.qty, close(pos.qty, f"{rating.lower()} rating"), [state])]
                return [Action(TRIM, pos.ticker, f"{rating} again against the {pos.side}: close half ({qty})", qty,
                               close(qty, f"{rating.lower()} rating"), [state])]
        # The supply chain breaking under a long: get out before it shows in the price.
        chain = (decision.chain_risk or "").upper()
        if long and policy.chain_gate and chain == "CRITICAL":
            return [Action(EXIT, pos.ticker, f"CRITICAL supply-chain risk under the long: close at market ({r_now:+.2f}R)", pos.qty,
                           close(pos.qty, "supply-chain risk"), [state])]

    actions: list[Action] = []
    # 3. Target reached: bank part, let the rest trail.
    if pos.target and (best - pos.target) * s >= 0 and not pos.scaled_out:
        qty = max(1, int(pos.qty * policy.scale_out_pct / 100))
        actions.append(Action(TRIM, pos.ticker, f"Target {pos.target:.2f} reached: close {qty} ({policy.scale_out_pct:g}%), trail the rest", qty,
                              close(qty, "target"), [state]))

    # 4. Tighten the stop: breakeven at +1R, then an ATR trail behind the best price,
    #    and closer still while the supply chain is at HIGH risk under a long.
    new_stop, why = pos.stop, ""
    chain_high = bool(long and policy.chain_gate and decision and (decision.chain_risk or "").upper() == "HIGH")
    if chain_high and market.atr:
        tight = price - policy.chain_high_trail_atr * market.atr
        if tight > new_stop:
            new_stop, why = tight, f"HIGH supply-chain risk: {policy.chain_high_trail_atr:g} ATR under the price"
    if r_best >= policy.breakeven_at_r and (pos.avg_price - new_stop) * s > 0:
        new_stop, why = pos.avg_price, f"breakeven after +{r_best:.2f}R"
    if market.atr and ((new_stop - pos.avg_price) * s >= 0 or pos.scaled_out):
        trail = best - s * policy.trail_atr * market.atr
        if (trail - new_stop) * s > 0:
            new_stop, why = trail, f"trail {policy.trail_atr:g} ATR behind the best price {best:.2f}"
    if (new_stop - pos.stop) * s > 1e-6 and (price - new_stop) * s > 0:
        word = "Raise" if long else "Lower"
        actions.append(Action(MOVE_STOP, pos.ticker, f"{word} stop {pos.stop:.2f} → {new_stop:.2f} ({why})", 0,
                              {"type": "replace_stop", "symbol": pos.ticker, "stop": round(new_stop, 2), "direction": pos.side}, [state]))

    # 5. Time stop: a trade that has gone nowhere is capital doing nothing.
    if held >= policy.max_holding_days and r_now < policy.time_stop_min_r and not actions:
        return [Action(EXIT, pos.ticker, f"Time stop: {held} days held at {r_now:+.2f}R (needs {policy.time_stop_min_r:g}R by day {policy.max_holding_days})",
                       pos.qty, close(pos.qty, "time stop"), [state])]

    # 6. Fresh eyes: re-run the agents on a schedule, or after a big move.
    since = _days(pos.last_analysis, market.date) if pos.last_analysis else held
    moved = abs(price - (pos.last_analysis_price or pos.avg_price)) / market.atr if market.atr else 0
    if since >= policy.reanalyse_every_days or moved >= policy.reanalyse_move_atr:
        reason = f"{since} days since last analysis" if since >= policy.reanalyse_every_days else f"moved {moved:.1f} ATR since last analysis"
        actions.append(Action(REANALYSE, pos.ticker, f"Re-analyse: {reason}", 0, None, [state]))

    if not any(a.kind in (TRIM, MOVE_STOP) for a in actions):
        actions.insert(0, Action(HOLD, pos.ticker, f"Hold {pos.side}: {r_now:+.2f}R, stop {pos.stop:.2f}" + (f", target {pos.target:.2f}" if pos.target else ""), 0, None, [state]))
    return actions
