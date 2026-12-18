"""The execution rules: entries, sizing, kill switches, position management, the daily plan."""

import json
from dataclasses import replace

import pytest

from execution import (
    Account,
    Decision,
    Market,
    PaperBroker,
    Policy,
    Position,
    broker_for,
    daily_plan,
    load_policy,
)
from execution.levels import atr, complete, parse_levels
from execution.manage import review_position
from execution.rules import evaluate_entry, size

TODAY = "2026-11-20"
NVDA = ("**Rating**: Buy\n- **Entry**: scale in at a limit in the $209–$213 zone (specifically $211.00)\n"
        "- **Risk Management**: hard stop at $202.00. Treat the $226–$229 zone as overhead supply.")
P = Policy()


def account(**kw) -> Account:
    base = {"equity": 100_000, "cash": 100_000, "buying_power": 100_000, "peak_equity": 100_000, "day_start_equity": 100_000}
    return Account(**{**base, **kw})


def decision(text=NVDA, rating="BUY", trade_date=TODAY, ticker="NVDA") -> Decision:
    return Decision(ticker, rating, text, trade_date)


def mkt(price=211.0, atr_value=5.0, **kw) -> Market:
    return Market(price=price, atr=atr_value, date=TODAY, **kw)


def failed(action):
    return {c.rule for c in action.checks if not c.ok}


# ------------------------------------------------------------------ levels
@pytest.mark.unit
def test_levels_are_read_from_the_decision():
    lv = parse_levels(NVDA)
    assert (lv.entry, lv.stop, lv.target) == (211.0, 202.0, 227.5)


@pytest.mark.unit
def test_structured_levels_win():
    lv = parse_levels("**Entry Price**: 189.5\n**Stop Loss**: 172.0\n**Price Target**: 215")
    assert (lv.entry, lv.stop, lv.target) == (189.5, 172.0, 215.0)


@pytest.mark.unit
def test_missing_levels_fall_back_to_atr_and_r_multiple():
    lv = complete(parse_levels("**Rating**: Buy. Strong momentum."), price=100.0, atr_value=3.0, policy=P)
    assert (lv.entry, lv.stop, lv.target, lv.source) == (100.0, 94.0, 112.0, "fallback")


@pytest.mark.unit
def test_atr_is_wilders():
    bars = [{"h": 11, "l": 9, "c": 10}] * 20
    assert atr(bars, 14) == pytest.approx(2.0)
    assert atr(bars[:10], 14) is None


# ------------------------------------------------------------------ entries
@pytest.mark.unit
def test_a_clean_buy_enters_with_a_bracket_order():
    a = evaluate_entry(decision(), mkt(), account(), P)
    assert a.kind == "ENTER", failed(a)
    o = a.order
    assert o["type"] == "bracket" and o["entry"]["price"] == 211.0 and o["stop_loss"] == 202.0 and o["take_profit"] == 227.5
    # 0.5% of 100k = 500 risk / 9 per share = 55 shares; position cap 10k / 211 = 47 binds.
    assert a.qty == 47 and o["risk"] <= 500


@pytest.mark.unit
def test_overweight_trades_at_half_size():
    roomy = replace(P, max_position_pct=100)   # let the risk rule bind, not the position cap
    full = evaluate_entry(decision(), mkt(), account(), roomy)
    half = evaluate_entry(decision(rating="OVERWEIGHT"), mkt(), account(), roomy)
    assert half.qty == pytest.approx(full.qty / 2, abs=1)


@pytest.mark.unit
@pytest.mark.parametrize("rating", ["HOLD", "UNDERWEIGHT", "SELL", "REVIEW"])
def test_non_bullish_calls_sit_out(rating):
    a = evaluate_entry(decision(rating=rating), mkt(), account(), P)
    assert a.kind == "SIT_OUT" and "tradeable rating" in failed(a)


@pytest.mark.unit
def test_stale_decisions_sit_out():
    a = evaluate_entry(decision(trade_date="2026-11-10"), mkt(), account(), P)
    assert "decision is fresh" in failed(a)


@pytest.mark.unit
def test_a_stated_entry_waits_for_the_pullback_instead_of_sitting_out():
    a = evaluate_entry(decision(), mkt(price=216.0), account(), P)
    assert "not chasing" not in failed(a)
    assert a.kind == "ENTER" and a.order["entry"]["price"] == pytest.approx(211.0)


@pytest.mark.unit
def test_price_already_through_the_stop_sits_out():
    a = evaluate_entry(decision(), mkt(price=201.0), account(), P)
    assert "stop not already hit" in failed(a)


@pytest.mark.unit
def test_poor_reward_to_risk_sits_out():
    text = "**Entry Price**: 100\n**Stop Loss**: 95\n**Price Target**: 104"
    a = evaluate_entry(decision(text=text), mkt(price=100, atr_value=3), account(), P)
    assert "reward : risk" in failed(a)


@pytest.mark.unit
@pytest.mark.parametrize(("stop", "fails"), [(99.0, True), (80.0, True), (94.0, False)])
def test_stop_distance_must_be_sensible_in_atr(stop, fails):
    text = f"**Entry Price**: 100\n**Stop Loss**: {stop}\n**Price Target**: {100 + 3 * (100 - stop)}"
    a = evaluate_entry(decision(text=text), mkt(price=100, atr_value=3), account(), P)
    assert ("stop distance" in failed(a)) is fails


@pytest.mark.unit
def test_daily_loss_limit_blocks_new_entries():
    a = evaluate_entry(decision(), mkt(), account(equity=97_500, day_start_equity=100_000), P)
    assert "daily loss limit" in failed(a)


@pytest.mark.unit
def test_drawdown_kill_switch_blocks_entries_until_reset():
    assert "drawdown limit" in failed(evaluate_entry(decision(), mkt(), account(equity=89_000, day_start_equity=89_000), P))
    assert "drawdown limit" in failed(evaluate_entry(decision(), mkt(), account(halted=True), P))


@pytest.mark.unit
def test_losing_streak_halves_risk():
    roomy = replace(P, max_position_pct=100)
    calm = size(211, 202, 1.0, account(), roomy)[0]
    cold = size(211, 202, 1.0, account(recent_r=[1.2, -1, -1, -1]), roomy)[0]
    assert cold == pytest.approx(calm / 2, abs=1)


@pytest.mark.unit
def test_leverage_is_capped_at_one_without_margin():
    held = [Position("AAA", 450, 200, 190, 230, 190, TODAY)]   # 90k already deployed
    a = evaluate_entry(decision(), mkt(), account(positions=held), P)
    assert a.qty <= (100_000 - 90_000) // 211


@pytest.mark.unit
def test_margin_needs_allow_margin_and_never_exceeds_the_ceiling():
    assert Policy(max_gross_leverage=3.0).leverage_cap == 1.0
    assert Policy(max_gross_leverage=3.0, allow_margin=True).leverage_cap == 2.0
    assert Policy(max_gross_leverage=1.5, allow_margin=True).leverage_cap == 1.5


@pytest.mark.unit
def test_max_open_positions():
    held = [Position(f"T{i}", 1, 10, 9, 12, 9, TODAY) for i in range(8)]
    assert "open positions" in failed(evaluate_entry(decision(), mkt(), account(positions=held), P))


# ------------------------------------------------------------- open positions
def pos(**kw) -> Position:
    return Position(**{**{"ticker": "NVDA", "qty": 40, "avg_price": 211.0, "stop": 202.0, "target": 227.5, "initial_stop": 202.0,
                             "opened": "2026-11-17", "high": 213.0, "last_analysis": "2026-11-17", "last_analysis_price": 211.0}, **kw})


@pytest.mark.unit
def test_stop_traded_means_exit():
    (a,) = review_position(pos(), mkt(price=203, low=201.5), P)
    assert a.kind == "EXIT" and "Stop" in a.summary


@pytest.mark.unit
def test_a_new_sell_call_exits_and_underweight_trims_half():
    assert review_position(pos(), mkt(), P, decision(rating="SELL", trade_date=TODAY))[0].kind == "EXIT"
    again = replace(decision(rating="UNDERWEIGHT", trade_date=TODAY), previous_rating="UNDERWEIGHT")
    trim = review_position(pos(), mkt(), P, again)[0]
    assert trim.kind == "TRIM" and trim.qty == 20


@pytest.mark.unit
def test_breakeven_after_one_r():
    acts = review_position(pos(), mkt(price=219.0, high=220.5, atr_value=5), P)
    move = next(a for a in acts if a.kind == "MOVE_STOP")
    assert move.order["stop"] == 211.0


@pytest.mark.unit
def test_target_scales_out_and_trails_the_rest():
    acts = review_position(pos(), mkt(price=226.0, high=228.0, atr_value=3), P)
    kinds = [a.kind for a in acts]
    assert "TRIM" in kinds and next(a for a in acts if a.kind == "TRIM").qty == 20
    stop = next(a for a in acts if a.kind == "MOVE_STOP").order["stop"]
    assert stop == pytest.approx(228.0 - 2.5 * 3)


@pytest.mark.unit
def test_stops_never_move_down():
    acts = review_position(pos(stop=215.0, scaled_out=True), mkt(price=216.0, high=217.0, atr_value=5), P)
    assert not any(a.kind == "MOVE_STOP" for a in acts)


@pytest.mark.unit
def test_time_stop_exits_a_trade_going_nowhere():
    (a,) = review_position(pos(opened="2026-10-20", last_analysis="2026-11-18"), mkt(price=212.0, high=213.0), P)
    assert a.kind == "EXIT" and "Time stop" in a.summary


@pytest.mark.unit
def test_reanalysis_is_due_on_schedule_and_after_a_big_move():
    assert any(a.kind == "REANALYSE" for a in review_position(pos(last_analysis="2026-11-10"), mkt(), P))
    assert any(a.kind == "REANALYSE" for a in review_position(pos(), mkt(price=222.0, atr_value=5), P))   # 2.2 ATR


# ----------------------------------------------------------------- the plan
@pytest.mark.unit
def test_the_daily_plan_respects_caps_across_several_entries():
    decisions = {t: decision(ticker=t) for t in ("AAA", "BBB", "CCC")}
    markets = {t: mkt() for t in decisions}
    plan = daily_plan(account(buying_power=15_000), decisions, markets, P, TODAY)
    entered = [a for a in plan["actions"] if a["kind"] == "ENTER"]
    assert sum(a["order"]["value"] for a in entered) <= 15_000
    assert len(entered) < 3


@pytest.mark.unit
def test_the_plan_orders_exits_first_and_queues_analysis():
    acct = account(positions=[pos(ticker="OLD", last_analysis="2026-11-01")])
    plan = daily_plan(acct, {"NVDA": decision()}, {"OLD": mkt(price=200, low=199), "NVDA": mkt()}, replace(P, watchlist=("AMD",)), TODAY)
    assert plan["actions"][0]["kind"] == "EXIT"
    assert plan["analyse"] == ["AMD"]


# ----------------------------------------------------------- policy & broker
@pytest.mark.unit
def test_policy_reads_env_and_file(tmp_path):
    f = tmp_path / "policy.json"
    f.write_text(json.dumps({"risk_per_trade_pct": 1.0, "watchlist": ["nvda", "aapl"]}))
    p = load_policy({"EXEC_POLICY_FILE": str(f), "EXEC_MAX_OPEN_POSITIONS": "5", "EXEC_ALLOW_MARGIN": "yes"})
    assert (p.risk_per_trade_pct, p.max_open_positions, p.allow_margin, p.watchlist) == (1.0, 5, True, ("NVDA", "AAPL"))
    with pytest.raises(ValueError):
        load_policy({"EXEC_MODE": "yolo"})


@pytest.mark.unit
def test_live_mode_needs_two_switches(tmp_path):
    with pytest.raises(PermissionError):
        broker_for(Policy(mode="live"), tmp_path, env={})
    assert isinstance(broker_for(Policy(), tmp_path, env={}), PaperBroker)


@pytest.mark.unit
def test_paper_broker_round_trip(tmp_path):
    b = PaperBroker(tmp_path / "acct.json")
    assert b.account().equity == 100_000
    b.put_position(pos())
    b.submit({"type": "bracket", "symbol": "NVDA", "qty": 1})
    assert b.account().position("NVDA").qty == 40 and len(b.journal()) == 1
