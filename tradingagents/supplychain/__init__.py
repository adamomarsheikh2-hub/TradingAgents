"""Supply-chain background for the traded tickers: maps, a daily scan, and the
labels the Supply Chain Analyst ends its report with."""

import re

from .chains import CHAINS, Chain, Member, chain_for

RISK_LEVELS = ("LOW", "ELEVATED", "HIGH", "CRITICAL")
SIGNALS = ("SUPPORTIVE", "NEUTRAL", "ADVERSE")

_RISK = re.compile(r"supply[- ]chain risk\W{0,4}\s*(LOW|ELEVATED|HIGH|CRITICAL)\b", re.IGNORECASE)
_SIGNAL = re.compile(r"chain signal\W{0,4}\s*(SUPPORTIVE|NEUTRAL|ADVERSE)\b", re.IGNORECASE)


def parse_labels(report: str) -> tuple[str, str]:
    """The report's closing risk level and signal, upper case; "" when missing.

    The last match wins, so a level quoted earlier in the text cannot override
    the one the analyst closed with.
    """
    text = report or ""
    risk = _RISK.findall(text)
    signal = _SIGNAL.findall(text)
    return (risk[-1].upper() if risk else "", signal[-1].upper() if signal else "")


__all__ = ["CHAINS", "Chain", "Member", "chain_for", "parse_labels", "RISK_LEVELS", "SIGNALS"]
