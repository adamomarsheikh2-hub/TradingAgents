"""The risk policy: every number the execution rules use, in one place.

The agents decide direction. These limits decide whether a trade happens, how
big it is, and how it is protected; nothing here is left to a model. Defaults
are deliberately conservative starting points, not recommendations: set your
own in the environment (EXEC_* variables) or a JSON file (EXEC_POLICY_FILE).
"""

import json
import os
from dataclasses import asdict, dataclass, fields


@dataclass(frozen=True)
class Policy:
    # --- mode -----------------------------------------------------------
    mode: str = "paper"                 # paper | live. Live also needs EXEC_LIVE_CONFIRM=yes.
    broker: str = "local"               # local (simulated book on disk) | alpaca (Alpaca paper account)
    allow_short: bool = False           # a Sell on a flat book is sat out, not shorted

    # --- per-trade risk ---------------------------------------------------
    risk_per_trade_pct: float = 0.5     # equity lost if the stop is hit, before slippage
    overweight_size: float = 0.5        # Overweight trades at this fraction of a Buy's size
    max_position_pct: float = 10.0      # one position's value, as % of equity
    min_reward_risk: float = 1.5        # target distance / stop distance, at entry

    # --- stop / target sanity --------------------------------------------
    atr_period: int = 14
    min_stop_atr: float = 0.5           # a stop closer than this many ATRs is noise
    max_stop_atr: float = 4.0           # a stop further than this is too loose to size
    fallback_stop_atr: float = 2.0      # stop used when the decision states none
    fallback_target_rr: float = 2.0     # target used when the decision states none

    # --- entry -------------------------------------------------------------
    max_chase_pct: float = 1.0          # don't buy more than this % above the planned entry
    entry_ttl_days: int = 3             # unfilled entry orders are cancelled after this
    max_decision_age_days: int = 3      # older decisions are re-analysed, not traded

    # --- portfolio -----------------------------------------------------------
    max_open_positions: int = 8
    max_gross_leverage: float = 1.0     # gross exposure / equity. Above 1.0 needs allow_margin.
    max_net_exposure_pct: float = 60.0  # |longs - shorts| as % of equity: caps a one-way book (0 = off)
    max_per_sector: int = 3             # same-direction positions per sector (0 = off)
    min_trade_value: float = 2000.0     # an entry smaller than this (after every cap) is skipped, not placed
    allow_margin: bool = False
    max_margin_leverage: float = 2.0    # hard ceiling even with margin (Reg T overnight)

    # --- kill switches ---------------------------------------------------------
    max_daily_loss_pct: float = 2.0     # no new entries for the rest of the day
    max_drawdown_pct: float = 10.0      # from equity peak: no new entries until reset by hand
    losing_streak: int = 3              # after this many losses in a row, risk is halved
    streak_risk_factor: float = 0.5

    # --- managing open positions -------------------------------------------------
    breakeven_at_r: float = 1.0         # move the stop to entry once price is this many R up
    trail_atr: float = 2.5              # after breakeven, trail the stop this many ATRs below the high
    scale_out_pct: float = 50.0         # % of the position sold at the target; the rest trails
    max_holding_days: int = 20          # time stop: exit if still under time_stop_min_r by then
    time_stop_min_r: float = 0.5
    reanalyse_every_days: int = 5       # fresh agent run on each open position
    reanalyse_move_atr: float = 2.0     # ...or sooner if price moves this many ATRs

    # --- supply-chain gate (the Supply Chain Analyst's closing risk level) -------------
    chain_gate: bool = True             # off: the report still informs the agents, the rules ignore it
    chain_high_size: float = 0.5        # HIGH risk: new longs trade at this fraction of their size
    chain_high_trail_atr: float = 1.5   # HIGH risk: an open long's stop tightens to this many ATRs under price
    # CRITICAL risk: no new longs, and open longs are closed.

    # --- market trend (SPY against its moving average) ----------------------------
    trend_filter: bool = True           # off: entries ignore the market's trend
    trend_ma_days: int = 50             # SPY above this average = uptrend, below = downtrend
    counter_trend_size: float = 0.5     # an entry against the trend trades at this fraction of its size

    # --- entry guard (all day, code only: no model calls) ---------------------------
    guard_entries: bool = True          # off: waiting entry orders are only re-judged in the evening
    guard_move_atr: float = 2.0         # cancel a waiting entry when its stock moves this many ATRs in a day
    guard_earnings_days: int = 1        # ...or when earnings fall within this many trading days
    guard_every_min: int = 15           # how often the guard looks during market hours

    # --- daily scan ----------------------------------------------------------------
    max_analyses_per_day: int = 4       # each full run costs ~30 minutes of model time
    watchlist: tuple = ()

    @property
    def leverage_cap(self) -> float:
        """The gross leverage actually allowed: 1.0 without margin, never above the ceiling."""
        if not self.allow_margin:
            return min(1.0, self.max_gross_leverage)
        return min(self.max_gross_leverage, self.max_margin_leverage)

    def to_dict(self) -> dict:
        return {**asdict(self), "leverage_cap": self.leverage_cap}


def _coerce(value: str, like):
    if isinstance(like, bool):
        return value.strip().lower() in ("1", "true", "yes", "on")
    if isinstance(like, int):
        return int(value)
    if isinstance(like, float):
        return float(value)
    if isinstance(like, tuple):
        return tuple(v.strip().upper() for v in value.split(",") if v.strip())
    return value


def load_policy(env=None) -> Policy:
    """Defaults, then a JSON file (EXEC_POLICY_FILE), then EXEC_<FIELD> variables."""
    env = os.environ if env is None else env
    values = {}
    path = env.get("EXEC_POLICY_FILE")
    if path and os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            values.update(json.load(f))
    defaults = Policy()
    for f in fields(Policy):
        raw = env.get(f"EXEC_{f.name.upper()}")
        if raw not in (None, ""):
            values[f.name] = _coerce(raw, getattr(defaults, f.name))
    if "watchlist" in values and isinstance(values["watchlist"], list):
        values["watchlist"] = tuple(v.upper() for v in values["watchlist"])
    policy = Policy(**{k: v for k, v in values.items() if k in {f.name for f in fields(Policy)}})
    if policy.broker not in ("local", "alpaca"):
        raise ValueError(f"EXEC_BROKER must be local or alpaca, got {policy.broker!r}")
    if policy.mode not in ("paper", "live"):
        raise ValueError(f"EXEC_MODE must be paper or live, got {policy.mode!r}")
    return policy
