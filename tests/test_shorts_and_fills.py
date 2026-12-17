"""Entries that can fill, the trading-day entry timeout, shorting, bare ratings, and an empty decision retried."""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from unittest.mock import MagicMock

import pytest

from execution import Account, Decision, Market, Policy, Position, daily_plan
from execution.alpaca import AlpacaBroker
from execution.execute import execute_plan
from execution.manage import review_position
from execution.rules import evaluate_entry
from tests.test_alpaca import FakeAlpaca

TODAY = "2026-12-01"
P = Policy(max_position_pct=100)                      # let the risk rule bind
SHORTS = replace(P, allow_short=True)
BARE = "**Overweight**\n\n**Executive Summary**\nAdd on strength."   # no levels stated


def account(**kw):
    base = {"equity": 100_000, "cash": 100_000, "buying_power": 200_000, "peak_equity": 100_000, "day_start_equity": 100_000}
    return Account(**{**base, **kw})


def mkt(price=100.0, atr=2.0, **kw):
    return Market(price=price, atr=atr, date=TODAY, **kw)


def dec(rating, text=BARE, ticker="JPM"):
    return Decision(ticker, rating, text, TODAY)


def failed(a):
    return {c.rule for c in a.checks if not c.ok}


# ------------------------------------------------------------ fillable entries
@pytest.mark.unit
def test_without_a_stated_entry_the_limit_allows_the_chase_so_it_can_fill():
    a = evaluate_entry(dec("BUY"), mkt(), account(), P)
    assert a.kind == "ENTER", failed(a)
    assert a.order["entry"]["price"] == pytest.approx(100 * (1 + P.max_chase_pct / 100))
    assert a.order["entry_stated"] is False


@pytest.mark.unit
def test_a_stated_entry_is_a_level_to_wait_for():
    text = "**Entry Price**: 97\n**Stop Loss**: 93\n**Price Target**: 106"
    a = evaluate_entry(dec("BUY", text), mkt(price=97.5), account(), P)
    assert a.kind == "ENTER", failed(a)
    assert a.order["entry"]["price"] == 97.0 and a.order["entry_stated"] is True


@pytest.mark.unit
def test_size_is_measured_from_the_worst_fill_so_risk_stays_in_budget():
    a = evaluate_entry(dec("BUY"), mkt(), account(), P)
    assert a.order["risk"] <= 100_000 * P.risk_per_trade_pct / 100 + 1e-6


# ----------------------------------------------------------------- shorting
@pytest.mark.unit
@pytest.mark.parametrize("rating", ["SELL", "UNDERWEIGHT"])
def test_bearish_calls_sit_out_while_shorting_is_off(rating):
    a = evaluate_entry(dec(rating), mkt(), account(), P)
    assert a.kind == "SIT_OUT" and "tradeable rating" in failed(a)
    assert "shorting is off" in next(c.detail for c in a.checks if c.rule == "tradeable rating")


@pytest.mark.unit
def test_a_sell_goes_short_with_the_stop_above_and_the_target_below():
    a = evaluate_entry(dec("SELL"), mkt(), account(), SHORTS)
    assert a.kind == "ENTER", failed(a)
    o = a.order
    assert (o["side"], o["direction"]) == ("sell", "short")
    assert o["stop_loss"] == pytest.approx(100 + SHORTS.fallback_stop_atr * 2)
    assert o["take_profit"] < 100 < o["stop_loss"]
    assert o["entry"]["price"] == pytest.approx(100 * (1 - SHORTS.max_chase_pct / 100))


@pytest.mark.unit
def test_underweight_shorts_at_the_partial_size():
    full = evaluate_entry(dec("SELL"), mkt(), account(), SHORTS)
    part = evaluate_entry(dec("UNDERWEIGHT"), mkt(), account(), SHORTS)
    assert part.qty == pytest.approx(full.qty * SHORTS.overweight_size, abs=1)


@pytest.mark.unit
def test_long_shaped_levels_in_a_bearish_call_are_not_used_for_the_short():
    text = "**Underweight**\n- **Entry**: trim at $354\n- **Risk Management**: hard stop at $340."   # a holder's stop, below
    a = evaluate_entry(dec("UNDERWEIGHT", text, "AAPL"), mkt(price=354, atr=6), account(), SHORTS)
    assert a.kind == "ENTER", failed(a)
    assert a.order["stop_loss"] > 354 and a.order["levels_from"] == "fallback"


@pytest.mark.unit
def test_no_shorting_a_stock_that_already_ran_through_the_stop():
    text = "**Entry Price**: 100\n**Stop Loss**: 104\n**Price Target**: 92"
    a = evaluate_entry(dec("SELL", text), mkt(price=105), account(), SHORTS)
    assert "stop not already hit" in failed(a)


@pytest.mark.unit
def test_the_plan_mixes_longs_and_shorts_under_one_leverage_cap():
    decisions = {"AAA": dec("BUY", ticker="AAA"), "BBB": dec("SELL", ticker="BBB")}
    plan = daily_plan(account(), decisions, {"AAA": mkt(), "BBB": mkt()}, SHORTS, TODAY)
    sides = {a["ticker"]: a["order"]["side"] for a in plan["actions"] if a["kind"] == "ENTER"}
    assert sides == {"AAA": "buy", "BBB": "sell"}
    assert plan["exposure"]["leverage_after"] <= SHORTS.leverage_cap


def short_pos(**kw):
    return Position(**{**{"ticker": "AMD", "qty": 50, "avg_price": 100.0, "stop": 104.0, "target": 92.0, "initial_stop": 104.0,
                          "opened": "2026-11-28", "high": 99.0, "last_analysis": "2026-11-28", "last_analysis_price": 100.0,
                          "side": "short"}, **kw})


@pytest.mark.unit
def test_a_short_is_stopped_when_the_high_reaches_the_stop():
    (a,) = review_position(short_pos(), mkt(price=103, high=104.5, low=101), SHORTS)
    assert a.kind == "EXIT" and a.order["side"] == "buy"


@pytest.mark.unit
def test_a_new_buy_covers_a_short_and_overweight_covers_half():
    assert review_position(short_pos(), mkt(price=98), SHORTS, dec("BUY", ticker="AMD"))[0].kind == "EXIT"
    again = replace(dec("OVERWEIGHT", ticker="AMD"), previous_rating="BUY")
    trim = review_position(short_pos(), mkt(price=98), SHORTS, again)[0]
    assert trim.kind == "TRIM" and trim.qty == 25 and trim.order["side"] == "buy"


@pytest.mark.unit
def test_a_short_moves_its_stop_down_to_breakeven_then_trails_and_never_up():
    acts = review_position(short_pos(), mkt(price=96.5, high=97, low=95.5, atr=1.0), SHORTS)
    stop = next(a for a in acts if a.kind == "MOVE_STOP").order["stop"]
    assert stop <= 100.0                                   # at or below entry
    stays = review_position(short_pos(stop=97.0, scaled_out=True), mkt(price=96, high=96.5, low=95.8, atr=1.0), SHORTS)
    assert not any(a.kind == "MOVE_STOP" and a.order["stop"] > 97.0 for a in stays)


@pytest.mark.unit
def test_a_short_scales_out_when_the_low_reaches_the_target():
    acts = review_position(short_pos(), mkt(price=92.5, high=94, low=91.8, atr=1.0), SHORTS)
    assert any(a.kind == "TRIM" and a.order["reason"] == "target" for a in acts)


# ------------------------------------------------------------------- Alpaca
@pytest.fixture
def alpaca(tmp_path):
    fake = FakeAlpaca()
    return fake, AlpacaBroker("key", "secret", tmp_path / "state.json", session=fake)


SHORT_BRACKET = {"type": "bracket", "side": "sell", "direction": "short", "qty": 50, "symbol": "AMD",
                 "entry": {"type": "limit", "price": 98.0}, "stop_loss": 104.0, "take_profit": 92.0}


@pytest.mark.unit
def test_alpaca_opens_a_short_with_a_sell_side_bracket(alpaca):
    fake, broker = alpaca
    broker.submit(dict(SHORT_BRACKET))
    body = next(j for m, p, j in fake.calls if m == "POST")
    assert body["side"] == "sell" and body["order_class"] == "bracket" and body["stop_loss"] == {"stop_price": "104.00"}


@pytest.mark.unit
def test_alpaca_reads_a_short_and_covers_it_on_the_buy_side(alpaca):
    fake, broker = alpaca
    broker.submit(dict(SHORT_BRACKET))
    fake.orders.clear()
    fake.positions["AMD"] = {"symbol": "AMD", "qty": "-50", "avg_entry_price": "98", "current_price": "95", "side": "short"}
    fake.n += 1
    fake.orders["s"] = {"id": "s", "symbol": "AMD", "side": "buy", "type": "stop", "qty": "50", "stop_price": "104", "created_at": datetime.now(UTC).isoformat()}
    p = broker.account().position("AMD")
    assert (p.side, p.qty, p.stop, p.initial_stop) == ("short", 50, 104.0, 104.0)
    out = broker.submit({"type": "market", "side": "buy", "symbol": "AMD", "qty": 25, "reason": "overweight rating"})
    assert out["event"] == "cover placed" and out["left"] == 25
    cover = [j for m, _, j in fake.calls if m == "POST" and j.get("type") == "market"][-1]
    reprotect = [j for m, _, j in fake.calls if m == "POST" and j.get("order_class") == "oco"][-1]
    assert cover["side"] == "buy" and reprotect["side"] == "buy" and reprotect["stop_loss"] == {"stop_price": "104.00"}


@pytest.mark.unit
def test_hard_to_borrow_names_are_not_shorted(alpaca):
    fake, broker = alpaca
    fake.hard_to_borrow.add("AMD")
    plan = {"actions": [{"kind": "ENTER", "ticker": "AMD", "order": dict(SHORT_BRACKET)}]}
    (r,) = execute_plan(broker, plan)
    assert r["status"] == "skipped" and "hard to borrow" in r["detail"]


@pytest.mark.unit
def test_a_closed_short_is_scored_in_r(alpaca):
    fake, broker = alpaca
    broker.submit(dict(SHORT_BRACKET))
    fake.orders.clear()
    fake.positions["AMD"] = {"symbol": "AMD", "qty": "-50", "avg_entry_price": "98", "current_price": "95", "side": "short"}
    broker.sync()
    fake.positions.clear()
    fake.closed.append({"symbol": "AMD", "side": "buy", "filled_avg_price": "92.0"})
    assert broker.sync()["recent_r"] == [1.0]               # risk 6 (98 → 104), gained 6


@pytest.mark.unit
def test_entry_timeout_counts_trading_sessions_not_days(alpaca):
    fake, broker = alpaca
    placed = datetime.now(UTC) - timedelta(days=6)
    fake.orders["e"] = {"id": "e", "symbol": "JPM", "side": "buy", "client_order_id": "ta-JPM-1", "created_at": placed.isoformat(), "qty": "5", "type": "limit"}
    fake.sessions = [(placed + timedelta(days=3)).date().isoformat()]   # a holiday week: one session since
    broker.sync(entry_ttl_days=3)
    assert "e" in fake.orders
    fake.sessions += [(placed + timedelta(days=d)).date().isoformat() for d in (4, 5)]
    broker.sync(entry_ttl_days=3)
    assert "e" not in fake.orders


# ------------------------------------------------- reading the decision itself
@pytest.mark.unit
@pytest.mark.parametrize(("text", "rating"), [
    ("**Underweight**\n\n**Executive Summary**\nAdopt an **Underweight** stance on AAPL.", "Underweight"),
    ("## Decision\n**Buy**\nBuild the position.", "Buy"),
    ("We would not Sell here; the evidence is mixed.", "REVIEW"),
    ("", "REVIEW"),
])
def test_a_bare_rating_line_is_read_and_prose_still_is_not(text, rating):
    from tradingagents.agents.rating import parse_rating
    assert parse_rating(text) == rating


@pytest.mark.unit
def test_an_empty_decision_is_asked_for_once_more():
    from tests.test_memory_log import _make_pm_state
    from tradingagents.agents.managers.portfolio_manager import create_portfolio_manager

    llm = MagicMock()
    llm.with_structured_output.side_effect = NotImplementedError("no tools")
    llm.invoke.side_effect = [MagicMock(content=""), MagicMock(content="**Sell**\n\n**Executive Summary**\nExit.")]
    out = create_portfolio_manager(llm)(_make_pm_state())
    assert llm.invoke.call_count == 2
    assert out["final_rating"] == "Sell"
