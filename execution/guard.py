"""Entry guard: cancel a waiting entry order when its setup has clearly changed.

Code only, no model calls. Run through the trading day and once after the
evening plan. A waiting entry is cancelled when

- its stock has moved ``guard_move_atr`` ATRs or more since the previous close
  (a gap or a sharp move: something happened the analysis did not see), or
- the company reports earnings within ``guard_earnings_days`` trading days
  (a coin flip the analysis cannot price).

The next evening's analysis decides afresh; nothing else is touched (held
positions and their stops are left alone).
"""

from __future__ import annotations

from datetime import date, timedelta


def trading_days_until(today: str, day: str) -> int | None:
    """Weekdays from ``today`` to ``day`` (0 = the same day); None if ``day`` is past."""
    a, b = date.fromisoformat(today), date.fromisoformat(day)
    if b < a:
        return None
    n, d = 0, a
    while d < b:
        d += timedelta(days=1)
        if d.weekday() < 5:
            n += 1
    return n


def guard_reasons(working: dict, quotes: dict, atrs: dict, earnings: dict, policy, today: str,
                  checks=("move", "earnings")) -> dict[str, str]:
    """Symbol -> why its waiting entry should be cancelled, for those that should."""
    out = {}
    for sym in working:
        if "earnings" in checks and earnings.get(sym):
            days = trading_days_until(today, earnings[sym])
            if days is not None and days <= policy.guard_earnings_days:
                out[sym] = f"earnings {earnings[sym]} ({'today' if days == 0 else f'in {days} trading day' + ('s' if days > 1 else '')})"
                continue
        q, a = quotes.get(sym), atrs.get(sym)
        if "move" in checks and q and a:
            moved = (q["last"] - q["prev_close"]) / a
            if abs(moved) >= policy.guard_move_atr:
                out[sym] = f"moved {moved:+.1f} ATR today ({q['prev_close']:.2f} to {q['last']:.2f}, limit {policy.guard_move_atr:g})"
    return out
