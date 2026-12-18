"""Glue between the runs and the execution rules: the latest decision per
ticker, today's prices, and the day's plan. Shared by the Execution page and
the autopilot so both see exactly the same plan."""

from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from execution import Decision, Market, broker_for, daily_plan
from execution.levels import atr
from tradingagents.dataflows.config import run_config
from tradingagents.dataflows.vendors.yahoo.ohlcv import load_ohlcv
from tradingagents.default_config import DEFAULT_CONFIG

MARKET_TZ = ZoneInfo("America/New_York")


def market_today() -> str:
    """The trading date in New York, where the market's day ends."""
    return datetime.now(MARKET_TZ).date().isoformat()


def execution_dir() -> Path:
    return Path(DEFAULT_CONFIG["results_dir"]) / "execution"


def make_broker(policy):
    return broker_for(policy, execution_dir())


def latest_decisions(manager) -> dict[str, Decision]:
    latest: dict[str, Decision] = {}
    for run in sorted(manager.runs.values(), key=lambda r: r.created):
        d = next((e for e in reversed(run.events) if e["type"] == "decision"), None)
        if d:
            chain = next((e.get("level") or "" for e in run.events if e["type"] == "chain_risk"), "")
            before = latest.get(run.ticker)
            latest[run.ticker] = Decision(run.ticker, str(d.get("rating") or "").upper(), d.get("text", ""), run.trade_date, run.id,
                                          chain_risk=chain, previous_rating=before.rating if before else "")
    return latest


def markets_for(tickers, policy, today: str) -> tuple[dict[str, Market], list[str]]:
    markets, missing = {}, []
    with run_config(DEFAULT_CONFIG.copy()):
        for ticker in sorted(set(tickers)):
            try:
                df = load_ohlcv(ticker, today).tail(60)
                bars = [{"h": float(r["High"]), "l": float(r["Low"]), "c": float(r["Close"])} for _, r in df.iterrows()]
                last = bars[-1]
                markets[ticker] = Market(last["c"], atr(bars, policy.atr_period), today, last["h"], last["l"])
            except Exception:   # a symbol with no prices is reported, not fatal
                missing.append(ticker)
    return markets, missing


def sectors(tickers) -> dict[str, str]:
    """Each ticker's sector, from its supply-chain map (big tech is one sector; others by benchmark ETF)."""
    from tradingagents.supplychain import chain_for

    out = {}
    for t in tickers:
        c = chain_for(t)
        if c:
            out[t] = c.sector
    return out


def market_trend(policy, today: str) -> str | None:
    """"up" when SPY closed above its moving average, "down" below, None when unknown or off."""
    if not policy.trend_filter:
        return None
    try:
        with run_config(DEFAULT_CONFIG.copy()):
            closes = [float(c) for c in load_ohlcv("SPY", today)["Close"].tail(policy.trend_ma_days) if c == c]
    except Exception:   # no data: trade without the filter rather than not at all
        return None
    if len(closes) < policy.trend_ma_days:
        return None
    return "up" if closes[-1] >= sum(closes) / len(closes) else "down"


def build_plan(manager, policy, broker, today: str | None = None) -> dict:
    today = today or market_today()
    account = broker.account()
    latest = latest_decisions(manager)
    working = broker.working_entries() if hasattr(broker, "working_entries") else {}
    tickers = set(latest) | {p.ticker for p in account.positions} | set(working)
    markets, missing = markets_for(tickers, policy, today)
    result = daily_plan(account, latest, markets, policy, today, working=working, sector_of=sectors(tickers),
                        trend=market_trend(policy, today))
    result["missing_prices"] = missing
    result["prices"] = {t: m.price for t, m in markets.items()}
    result["account"] = {"equity": account.equity, "buying_power": account.buying_power, "peak_equity": account.peak_equity,
                         "positions": len(account.positions), "halted": account.halted}
    result["policy"] = policy.to_dict()
    return result


_EARNINGS: dict[str, tuple[str, str | None]] = {}   # ticker -> (day fetched, next earnings date)


def earnings_dates(tickers, today: str) -> dict[str, str]:
    """Each ticker's next earnings date (YYYY-MM-DD) from Yahoo, fetched once a day; unknown ones are left out."""
    out = {}
    for t in tickers:
        if _EARNINGS.get(t, ("",))[0] != today:
            nxt = None
            try:
                import yfinance as yf

                cal = yf.Ticker(t).calendar or {}
                days = sorted(str(d)[:10] for d in (cal.get("Earnings Date") or []) if str(d)[:10] >= today)
                nxt = days[0] if days else None
            except Exception:   # no date is no guard, never a crash
                nxt = None
            _EARNINGS[t] = (today, nxt)
        if _EARNINGS[t][1]:
            out[t] = _EARNINGS[t][1]
    return out
