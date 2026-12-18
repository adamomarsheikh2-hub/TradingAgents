"""Entry rules: given a fresh decision, enter long, enter short, or sit out and say why.

Every rule is evaluated and recorded, passed or failed, so a plan shows the
whole reasoning rather than the first objection. A trade is placed only when
every rule passes. Bullish calls go long; bearish calls go short only when
the policy allows shorting.
"""

import math
from datetime import date

from .levels import levels_for
from .models import ENTER, SIT_OUT, Account, Action, Check, Decision, Market
from .policy import Policy


def _days(a: str, b: str) -> int:
    return (date.fromisoformat(b) - date.fromisoformat(a)).days


def direction_of(rating: str, policy: Policy) -> tuple[str | None, float]:
    """long / short / None for a rating, and the size weight it trades at."""
    r = rating.upper()
    if r == "BUY":
        return "long", 1.0
    if r == "OVERWEIGHT":
        return "long", policy.overweight_size
    if policy.allow_short and r == "SELL":
        return "short", 1.0
    if policy.allow_short and r == "UNDERWEIGHT":
        return "short", policy.overweight_size
    return None, 0.0


def risk_budget(account: Account, policy: Policy) -> tuple[float, str]:
    """Equity to risk on the next trade, and why it is that much."""
    pct = policy.risk_per_trade_pct
    streak = 0
    for r in reversed(account.recent_r):
        if r >= 0:
            break
        streak += 1
    if streak >= policy.losing_streak:
        pct *= policy.streak_risk_factor
        return account.equity * pct / 100, f"{pct:.2f}% of equity (halved after {streak} losses in a row)"
    return account.equity * pct / 100, f"{pct:.2f}% of equity"


def net_exposure(account: Account) -> float:
    """Longs minus shorts, at entry prices."""
    return sum(p.sign * p.qty * p.avg_price for p in account.positions)


def size(fill: float, stop: float, weight: float, account: Account, policy: Policy, direction: str = "long") -> tuple[int, list[str]]:
    """Shares: the smallest of the risk, position, leverage and buying-power limits.

    ``fill`` is the worst price the entry order can fill at (its limit), so the
    risk to the stop is never larger than budgeted.
    """
    budget, why = risk_budget(account, policy)
    per_share = abs(fill - stop)
    limits = {
        f"risk ({why})": math.floor(budget * weight / per_share),
        f"position cap {policy.max_position_pct:g}% of equity": math.floor(account.equity * policy.max_position_pct / 100 / fill),
        f"leverage cap {policy.leverage_cap:g}x": math.floor(max(0.0, account.equity * policy.leverage_cap - account.gross_exposure) / fill),
        "buying power": math.floor(account.buying_power / fill),
    }
    if policy.max_net_exposure_pct:
        s = 1 if direction == "long" else -1
        room = account.equity * policy.max_net_exposure_pct / 100 - s * net_exposure(account)
        limits[f"net exposure cap {policy.max_net_exposure_pct:g}% of equity"] = math.floor(max(0.0, room) / fill)
    qty = max(0, min(limits.values()))
    binding = min(limits, key=limits.get)
    return qty, [f"{name}: {n} shares" for name, n in limits.items()] + [f"binding: {binding}"]


def evaluate_entry(decision: Decision, market: Market, account: Account, policy: Policy,
                   sector_of: dict[str, str] | None = None, trend: str | None = None) -> Action:
    """``trend``: the market's trend, "up" or "down" (SPY against its average), None when unknown."""
    rating = decision.rating.upper()
    checks: list[Check] = []
    add = lambda rule, ok, detail: checks.append(Check(rule, bool(ok), detail))  # noqa: E731

    # The call itself.
    direction, weight = direction_of(rating, policy)
    if direction:
        add("tradeable rating", True, f"{rating} → {direction} at {weight:.0%} size")
    else:
        bearish = rating in ("SELL", "UNDERWEIGHT")
        add("tradeable rating", False, f"{rating} → " + ("no trade: shorting is off" if bearish else "no trade"))
    age = _days(decision.trade_date, market.date)
    add("decision is fresh", age <= policy.max_decision_age_days, f"{age} days old (limit {policy.max_decision_age_days})")
    held = account.position(decision.ticker)
    add("not already held", held is None, "no open position" if not held else f"already {held.side} in the book")

    # Kill switches.
    day_loss = (account.day_start_equity - account.equity) / account.day_start_equity * 100
    add("daily loss limit", day_loss < policy.max_daily_loss_pct, f"down {max(0, day_loss):.2f}% today (limit {policy.max_daily_loss_pct:g}%)")
    dd = (account.peak_equity - account.equity) / account.peak_equity * 100
    add("drawdown limit", not account.halted and dd < policy.max_drawdown_pct,
        "halted: reset by hand" if account.halted else f"{max(0, dd):.2f}% below peak (limit {policy.max_drawdown_pct:g}%)")
    add("open positions", len(account.positions) < policy.max_open_positions, f"{len(account.positions)} of {policy.max_open_positions}")

    # The supply chain: only limits longs. A short on a disrupted chain is the trade working.
    chain = (decision.chain_risk or "").upper()
    if direction == "long" and policy.chain_gate and chain == "CRITICAL":
        add("supply chain", False, "CRITICAL supply-chain risk: no new longs")
    elif direction == "long" and policy.chain_gate and chain == "HIGH":
        weight *= policy.chain_high_size
        add("supply chain", True, f"HIGH supply-chain risk: long trades at {policy.chain_high_size:.0%} of its size ({weight:.0%} overall)")
    elif chain:
        add("supply chain", True, f"{chain} supply-chain risk" + ("" if direction != "short" else ": does not limit shorts")
            + ("" if policy.chain_gate else " (gate off)"))
    else:
        add("supply chain", True, "no supply-chain read for this ticker")

    # Market trend: a trade against it is allowed, at a smaller size.
    if direction and policy.trend_filter and trend in ("up", "down"):
        against = (direction == "long") != (trend == "up")
        if against:
            weight *= policy.counter_trend_size
        add("market trend", True, f"SPY in a {trend}trend ({policy.trend_ma_days}-day average)"
            + (f": {direction} against it trades at {policy.counter_trend_size:.0%} of its size ({weight:.0%} overall)" if against else ""))

    # Sector cap: correlated names on the same side are one bet, not several.
    sector = (sector_of or {}).get(decision.ticker)
    if direction and sector and policy.max_per_sector:
        same = [p.ticker for p in account.positions if p.side == direction and (sector_of or {}).get(p.ticker) == sector]
        add("sector cap", len(same) < policy.max_per_sector,
            f"{len(same)} {direction}(s) in {sector}{': ' + ', '.join(same) if same else ''} (limit {policy.max_per_sector})")

    if not direction:
        add("position size", False, "0 shares")
        return Action(SIT_OUT, decision.ticker, f"Sit out: {', '.join(c.rule for c in checks if not c.ok)}", 0, None, checks)

    # Levels: s is +1 for a long, -1 for a short; "above" means in the trade's favour.
    s = 1 if direction == "long" else -1
    lv, stated = levels_for(decision.text, direction, market.price, market.atr, policy)
    have = lv.entry and lv.stop and (lv.entry - lv.stop) * s > 0
    side_word = "below" if s > 0 else "above"
    add(f"stop {side_word} entry", have, f"entry {lv.entry:.2f}, stop {lv.stop:.2f}" if have else "no usable stop (none stated and no ATR)")
    limit = None
    if have:
        stop_atr = abs(lv.entry - lv.stop) / market.atr if market.atr else None
        add("stop distance", stop_atr is None or policy.min_stop_atr <= stop_atr <= policy.max_stop_atr,
            f"{stop_atr:.2f} ATR (allowed {policy.min_stop_atr:g}–{policy.max_stop_atr:g})" if stop_atr else "no ATR to judge it")
        rr = (lv.target - lv.entry) * s / abs(lv.entry - lv.stop) if lv.target else 0
        add("reward : risk", rr >= policy.min_reward_risk, f"{rr:.2f} (min {policy.min_reward_risk:g}), target {lv.target:.2f}" if lv.target else "no target")
        chase = (market.price - lv.entry) / lv.entry * 100 * s
        # A stated entry is a limit that waits for the price to come back: it can
        # never fill worse than planned, so it is not chasing however far away it is.
        add("not chasing", stated or chase <= policy.max_chase_pct,
            f"order waits at {lv.entry:.2f}; price {market.price:.2f} is {abs(chase):.2f}% away" if stated and chase > 0
            else f"price {market.price:.2f} is {chase:+.2f}% past the entry (limit +{policy.max_chase_pct:g}%)")
        add("stop not already hit", (market.price - lv.stop) * s > 0, f"price {market.price:.2f} vs stop {lv.stop:.2f}")
        # A stated entry is a level to wait for. Without one, the limit sits the
        # chase allowance past today's price, so the order fills at the next
        # open unless the stock gaps further than the rules let it chase.
        limit = lv.entry if stated else market.price * (1 + s * policy.max_chase_pct / 100)

    qty, sizing = size(limit, lv.stop, weight, account, policy, direction) if have else (0, [])
    add("position size", qty >= 1, f"{qty} shares" + (f" · {'; '.join(sizing)}" if sizing else ""))
    if qty >= 1 and policy.min_trade_value:
        value = qty * limit
        add("worth placing", value >= policy.min_trade_value,
            f"${value:,.0f} (minimum ${policy.min_trade_value:,.0f}; the caps left too little room)" if value < policy.min_trade_value
            else f"${value:,.0f} (minimum ${policy.min_trade_value:,.0f})")

    if all(c.ok for c in checks):
        side = "buy" if direction == "long" else "sell"
        order = {
            "type": "bracket", "side": side, "direction": direction, "qty": qty, "symbol": decision.ticker,
            "entry": {"type": "limit", "price": round(limit, 2), "time_in_force": f"cancel after {policy.entry_ttl_days} trading days"},
            "stop_loss": round(lv.stop, 2), "take_profit": round(lv.target, 2),
            "risk": round(qty * abs(limit - lv.stop), 2), "value": round(qty * limit, 2),
            "levels_from": lv.source, "entry_stated": stated,
        }
        verb = "Buy" if direction == "long" else "Short"
        return Action(ENTER, decision.ticker, f"{verb} {qty} {decision.ticker} at {limit:.2f} limit, stop {lv.stop:.2f}, target {lv.target:.2f}", qty, order, checks)
    failed = [c.rule for c in checks if not c.ok]
    return Action(SIT_OUT, decision.ticker, f"Sit out: {', '.join(failed)}", 0, None, checks)
