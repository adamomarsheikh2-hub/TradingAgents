"""What the rules read (account, positions, decisions, market) and what they produce (actions)."""

from dataclasses import asdict, dataclass, field


@dataclass
class Position:
    ticker: str
    qty: float
    avg_price: float
    stop: float                      # current protective stop
    target: float | None
    initial_stop: float              # the stop at entry: one R is avg_price - initial_stop
    opened: str                      # YYYY-MM-DD
    high: float = 0.0                # best price since entry, for trailing: highest for a long, lowest for a short
    scaled_out: bool = False
    last_analysis: str | None = None
    last_analysis_price: float | None = None
    side: str = "long"               # long | short; qty is always positive

    @property
    def sign(self) -> int:
        return 1 if self.side == "long" else -1

    @property
    def risk_per_share(self) -> float:
        first = self.initial_stop if self.initial_stop is not None else self.stop   # no record: the live stop stands in
        return max(1e-9, (self.avg_price - first) * self.sign)

    def r_multiple(self, price: float) -> float:
        return (price - self.avg_price) * self.sign / self.risk_per_share


@dataclass
class Account:
    equity: float
    cash: float
    buying_power: float
    peak_equity: float
    day_start_equity: float
    positions: list[Position] = field(default_factory=list)
    recent_r: list[float] = field(default_factory=list)   # closed trades' R multiples, newest last
    halted: bool = False                                  # drawdown kill switch, reset by hand

    @property
    def gross_exposure(self) -> float:
        return sum(abs(p.qty) * p.avg_price for p in self.positions)

    def position(self, ticker: str) -> Position | None:
        return next((p for p in self.positions if p.ticker == ticker), None)


@dataclass(frozen=True)
class Decision:
    ticker: str
    rating: str                      # BUY | OVERWEIGHT | HOLD | UNDERWEIGHT | SELL | REVIEW
    text: str
    trade_date: str                  # the date the analysis was for
    run_id: str = ""
    chain_risk: str = ""             # Supply Chain Analyst: LOW | ELEVATED | HIGH | CRITICAL, "" when it did not run
    previous_rating: str = ""        # the analysis before this one on the same ticker, "" when none


@dataclass(frozen=True)
class Market:
    price: float
    atr: float | None
    date: str                        # today, YYYY-MM-DD
    high: float | None = None        # today's high, for trailing
    low: float | None = None


@dataclass(frozen=True)
class Check:
    rule: str
    ok: bool
    detail: str


# Action kinds, in the order a day's plan is carried out.
EXIT, TRIM, MOVE_STOP, ENTER, HOLD, REANALYSE, SIT_OUT = "EXIT", "TRIM", "MOVE_STOP", "ENTER", "HOLD", "REANALYSE", "SIT_OUT"
CANCEL, WORKING = "CANCEL", "WORKING"   # an unfilled entry order: withdrawn, or left working
ORDER = {EXIT: 0, TRIM: 1, MOVE_STOP: 2, CANCEL: 3, ENTER: 4, WORKING: 5, HOLD: 6, REANALYSE: 7, SIT_OUT: 8}


@dataclass
class Action:
    kind: str
    ticker: str
    summary: str
    qty: float = 0
    order: dict | None = None        # what would be sent to the broker
    checks: list[Check] = field(default_factory=list)

    def to_dict(self) -> dict:
        d = asdict(self)
        d["checks"] = [asdict(c) for c in self.checks]
        return d
