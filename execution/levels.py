"""Prices the rules work from: the levels a decision states, and ATR.

The decision's prose is parsed for entry, stop and take-profit (labelled
fields first, then the labelled line, then prose), matching the dashboard.
Ranges like "$209-$213" read as their midpoint.
"""

import re
from dataclasses import dataclass

NUM = r"([\d,]+(?:\.\d+)?)"


@dataclass(frozen=True)
class Levels:
    entry: float | None = None
    stop: float | None = None
    target: float | None = None
    source: str = "decision"        # decision | fallback | mixed


def _num(text: str | None) -> float | None:
    if not text:
        return None
    text = text.replace(",", "")
    parts = re.split(r"\s*[–-]\s*\$?", text)
    try:
        values = [float(p) for p in parts if p]
    except ValueError:
        return None
    return sum(values) / len(values) if values else None


def _first(text: str, *patterns: str) -> float | None:
    for p in patterns:
        m = re.search(p, text, re.IGNORECASE)
        if m:
            return _num(m.group(1))
    return None


def _labelled_line(text: str, label: str) -> str:
    m = re.search(rf"\*\*{label}\*\*\s*:?([^\n]*)", text, re.IGNORECASE)
    return m.group(1) if m else ""


def _price_in(line: str, preferred: str) -> float | None:
    if not line:
        return None
    m = re.search(rf"(?:{preferred})\s*\$?\s?{NUM}", line, re.IGNORECASE)
    if m:
        return _num(m.group(1))
    m = re.search(r"\$\s?([\d.]+)\s*[–-]\s*\$?\s?([\d.]+)", line)
    if m:
        return (float(m.group(1)) + float(m.group(2))) / 2
    m = re.search(rf"\$\s?{NUM}", line)
    return _num(m.group(1)) if m else None


def parse_levels(text: str) -> Levels:
    t = text or ""
    entry = (_first(t, rf"\*\*Entry Price\*\*\s*:\s*\$?{NUM}")
             or _price_in(_labelled_line(t, "Entry"), r"specifically|limit(?: order)?(?: at| near)?|entry (?:at|near)|buy (?:at|near)|around|near")
             or _first(t, rf"(?:enter|entry|buy)\s+(?:at|near|around)\s*\$\s?{NUM}"))
    stop = _first(t, rf"\*\*Stop[- ]?Loss\*\*\s*:\s*\$?{NUM}",
                  rf"stop(?:[- ]loss)?\s*(?:at|of|is|:|=)\s*\$\s?{NUM}",
                  rf"stop[^$\n]{{0,40}}?\$\s?{NUM}")
    target = _first(t, rf"\*\*(?:Price Target|Take[- ]Profit|Target)\*\*\s*:\s*\$?{NUM}",
                    rf"(?:take[- ]profit|price target|profit target|target price)[^$\n]{{0,40}}?\$\s?{NUM}")
    if target is None:
        m = re.search(r"\$\s?([\d.]+)\s*[–-]\s*\$?\s?([\d.]+)[^.\n]{0,40}(?:overhead supply|resistance|target)", t, re.IGNORECASE)
        if m:
            target = (float(m.group(1)) + float(m.group(2))) / 2
    return Levels(entry, stop, target)


def atr(bars: list[dict], period: int = 14) -> float | None:
    """Wilder's average true range from daily bars [{h, l, c}], oldest first."""
    if len(bars) < period + 1:
        return None
    trs = []
    for prev, bar in zip(bars, bars[1:], strict=False):
        trs.append(max(bar["h"] - bar["l"], abs(bar["h"] - prev["c"]), abs(bar["l"] - prev["c"])))
    value = sum(trs[:period]) / period
    for tr in trs[period:]:
        value = (value * (period - 1) + tr) / period
    return value


def complete(levels: Levels, price: float, atr_value: float | None, policy) -> Levels:
    """Fill what the decision left out: entry at the market, an ATR stop, an R-multiple target."""
    entry, stop, target, filled = levels.entry, levels.stop, levels.target, False
    if entry is None:
        entry, filled = price, True
    if stop is None and atr_value:
        stop, filled = entry - policy.fallback_stop_atr * atr_value, True
    if target is None and stop is not None and stop < entry:
        target, filled = entry + policy.fallback_target_rr * (entry - stop), True
    source = levels.source if not filled else ("fallback" if levels == Levels() else "mixed")
    return Levels(entry, stop, target, source)


def levels_for(text: str, direction: str, price: float, atr_value: float | None, policy) -> tuple[Levels, bool]:
    """Entry, stop and target for a long or a short, and whether the entry was stated.

    A long uses what the decision states, completed from ATR. A bearish
    decision's prose often describes levels for someone holding the stock, so
    a short uses them only when they read as a short (stop above the entry,
    target below); otherwise it falls back to ATR from the current price.
    """
    parsed = parse_levels(text)
    if direction == "long":
        # A stop at or above the entry, or a target at or below it, was misread
        # (often a level for a short or for someone trimming): drop it and let
        # ATR fill it, as a short does.
        e = parsed.entry or price
        stop = parsed.stop if parsed.stop is not None and parsed.stop < e else None
        target = parsed.target if parsed.target is not None and parsed.target > e else None
        lv = complete(Levels(parsed.entry, stop, target, parsed.source), price, atr_value, policy)
        return lv, parsed.entry is not None
    e, s, t = parsed.entry, parsed.stop, parsed.target
    if e and s and s > e and (t is None or t < e):
        if t is None:
            t = e - policy.fallback_target_rr * (s - e)
        return Levels(e, s, t, "decision"), True
    if not atr_value:
        return Levels(price, None, None, "fallback"), False
    stop = price + policy.fallback_stop_atr * atr_value
    return Levels(price, stop, price - policy.fallback_target_rr * (stop - price), "fallback"), False
