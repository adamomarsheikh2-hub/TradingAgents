"""The daily scan: one ordered plan for the day.

1. Every open position is reviewed (exit, trim, tighten, hold, re-analyse).
2. Every fresh decision on a name not held is checked for entry. Entries are
   taken in order of reward : risk, each one counted against the caps before
   the next is checked, so together they can never breach a limit.
3. The analysis queue for today: positions due a re-analysis first, then
   watchlist names with no fresh decision, up to the daily budget.

The plan is advice to the broker layer; nothing here sends an order.
"""

from dataclasses import replace

from .levels import complete, parse_levels
from .manage import review_position
from .models import ENTER, ORDER, REANALYSE, Account, Decision, Market, Position
from .policy import Policy
from .rules import evaluate_entry


def daily_plan(account: Account, decisions: dict[str, Decision], markets: dict[str, Market], policy: Policy, today: str) -> dict:
    actions, queue = [], []

    for pos in account.positions:
        market = markets.get(pos.ticker)
        if not market:
            continue
        for action in review_position(pos, market, policy, decisions.get(pos.ticker)):
            actions.append(action)
            if action.kind == REANALYSE:
                queue.append(pos.ticker)

    # Entries, best reward : risk first, each counted against the caps.
    def rr(d: Decision) -> float:
        m = markets.get(d.ticker)
        if not m:
            return 0
        lv = complete(parse_levels(d.text), m.price, m.atr, policy)
        return (lv.target - lv.entry) / (lv.entry - lv.stop) if lv.target and lv.stop and lv.entry and lv.entry > lv.stop else 0

    sim = replace(account, positions=list(account.positions))
    for d in sorted((d for t, d in decisions.items() if not account.position(t)), key=rr, reverse=True):
        market = markets.get(d.ticker)
        if not market:
            continue
        action = evaluate_entry(d, market, sim, policy)
        actions.append(action)
        if action.kind == ENTER:
            o = action.order
            sim.positions.append(Position(d.ticker, o["qty"], o["entry"]["price"], o["stop_loss"], o["take_profit"], o["stop_loss"], today))
            sim.buying_power -= o["value"]
        if action.kind != ENTER and any(c.rule == "decision is fresh" and not c.ok for c in action.checks):
            queue.append(d.ticker)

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
        "exposure": {
            "equity": account.equity, "gross_before": round(account.gross_exposure, 2),
            "gross_after": round(sim.gross_exposure, 2), "leverage_after": round(sim.gross_exposure / account.equity, 3) if account.equity else None,
            "leverage_cap": policy.leverage_cap, "positions_after": len(sim.positions),
        },
    }
