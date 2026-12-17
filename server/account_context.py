"""What the decision agents are told about the account before a run, and how
their rating will be carried out.

Without this the agents are told the portfolio is unknown, so they write
advice for every kind of holder ("trim if you own it, stay flat if you
don't") and rate Underweight, which the rules execute as a short. With it,
the rating is a decision for this account, in the terms the rules use.
"""

from execution import load_policy

from .trading import make_broker


def _money(v: float) -> str:
    return f"${v:,.0f}"


def contract(ticker: str, side: str | None, policy) -> list[str]:
    """How each rating will be executed for this account's position in the ticker."""
    part = f"{policy.overweight_size:.0%}"
    if side == "long":
        rows = [("Buy", "keep the long (the system does not add to positions)"),
                ("Overweight", "keep the long"),
                ("Hold", "keep the long; stops are managed by the rules"),
                ("Underweight", "sell half of the long if the previous analysis was also Underweight or Sell; otherwise keep it"),
                ("Sell", "close the whole long")]
    elif side == "short":
        rows = [("Sell", "keep the short (the system does not add to positions)"),
                ("Underweight", "keep the short"),
                ("Hold", "keep the short; stops are managed by the rules"),
                ("Overweight", "cover half of the short if the previous analysis was also Overweight or Buy; otherwise keep it"),
                ("Buy", "cover the whole short")]
    else:
        short = policy.allow_short
        rows = [("Buy", "open a long at full size"),
                ("Overweight", f"open a long at {part} of full size"),
                ("Hold", "no trade: stay flat"),
                ("Underweight", f"open a SHORT at {part} of full size" if short else "no trade (shorting is off)"),
                ("Sell", "open a SHORT at full size" if short else "no trade (shorting is off)")]
    lines = [f"How your rating will be executed for {ticker} in this account (automatically, after the close):"]
    lines += [f"- {r}: {what}" for r, what in rows]
    lines.append(f"Full size risks {policy.risk_per_trade_pct:g}% of equity between entry and stop, within the position, "
                 "leverage, sector and net-exposure caps. The entry, stop-loss and target you state are used when they are valid.")
    if side is None:
        lines.append("Rate for this account as it stands: if you would not open a short here, rate Hold rather than "
                     "Underweight or Sell; if you would not open a long, rate Hold rather than Overweight or Buy.")
    else:
        lines.append(f"Rate for this account as it stands: the ratings above act on the existing {side} position.")
    return lines


class AccountContext:
    """The account snapshot rendered for one ticker; create_run_state calls render()."""

    def __init__(self, account, working: dict, policy, label: str):
        self.account, self.working, self.policy, self.label = account, working, policy, label

    def render(self, ticker: str) -> str:
        t = ticker.strip().upper()
        a = self.account
        pos = a.position(t)
        lines = [f"Portfolio at the analysis date ({self.label}, read from the broker before this run):",
                 f"- Equity {_money(a.equity)}, buying power {_money(a.buying_power)}, {len(a.positions)} open position(s)."]
        if pos:
            lines.append(f"- Current position in {t}: {pos.side} {pos.qty:g} shares at an average {pos.avg_price:,.2f}, "
                         f"stop {pos.stop:,.2f}" + (f", target {pos.target:,.2f}" if pos.target else "") + f", opened {pos.opened}.")
        else:
            lines.append(f"- No current position in {t} (flat).")
        w = self.working.get(t)
        if w:
            lines.append(f"- A working entry order in {t} is not yet filled: {w['direction']} {w['qty']:g} at {w['limit']:,.2f} limit"
                         + (f", stop {w['stop']:,.2f}" if w.get("stop") else "") + (f", target {w['target']:,.2f}" if w.get("target") else "")
                         + f", placed {w['placed']}. Today's rating decides whether it stays, is replaced, or is cancelled.")
        others = [p for p in a.positions if p.ticker != t]
        if others:
            lines.append("- Other positions: " + ", ".join(f"{p.ticker} {p.side} {p.qty:g}" for p in others))
        other_w = [x for s, x in self.working.items() if s != t]
        if other_w:
            lines.append("- Other working entries: " + ", ".join(f"{x['symbol']} {x['direction']} {x['qty']:g}" for x in other_w))
        lines.append("")
        lines += contract(t, pos.side if pos else None, self.policy)
        return "\n".join(lines)


def account_context(policy=None, broker=None) -> AccountContext | None:
    """The live account for the agents, or None when the broker cannot be read (the run goes on without it)."""
    try:
        policy = policy or load_policy()
        broker = broker or make_broker(policy)
        account = broker.account()
        working = broker.working_entries() if hasattr(broker, "working_entries") else {}
    except Exception:   # a broker outage must not stop the analysis
        return None
    label = f"{'Alpaca' if policy.broker == 'alpaca' else 'local'} {policy.mode} account"
    return AccountContext(account, working, policy, label)
