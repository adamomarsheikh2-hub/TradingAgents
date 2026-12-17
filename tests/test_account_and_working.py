"""The account the agents are told about, working entry orders in the plan, and the one-way caps."""

from dataclasses import replace

import pytest

from execution import Account, Decision, Market, Policy, Position, daily_plan
from execution.execute import execute_plan
from execution.rules import evaluate_entry

pytest.importorskip("fastapi")

from server.account_context import AccountContext, account_context, contract  # noqa: E402

TODAY = "2026-12-02"
P = Policy(max_position_pct=100, allow_short=True, max_open_positions=10, risk_per_trade_pct=1.0, overweight_size=0.75,
           max_decision_age_days=0, max_net_exposure_pct=0, max_per_sector=0)
TEXT = {"BUY": "**Rating**: Buy", "UNDERWEIGHT": "**Rating**: Underweight", "HOLD": "**Rating**: Hold"}


def account(**kw):
    base = {"equity": 100_000, "cash": 100_000, "buying_power": 200_000, "peak_equity": 100_000, "day_start_equity": 100_000}
    return Account(**{**base, **kw})


def mkt(price=100.0, atr=2.0):
    return Market(price=price, atr=atr, date=TODAY, high=price, low=price)


def dec(t, rating, day=TODAY):
    return Decision(t, rating, TEXT[rating], day, f"r-{t}")


def working_from(action) -> dict:
    o = action.order
    return {"symbol": o["symbol"], "direction": o["direction"], "qty": o["qty"], "limit": o["entry"]["price"],
            "stop": o["stop_loss"], "target": o["take_profit"], "placed": "2026-12-01", "id": "o1"}


# ------------------------------------------------------ what the agents see
@pytest.mark.unit
def test_a_flat_account_is_told_underweight_opens_a_short_and_to_hold_otherwise():
    text = AccountContext(account(), {}, P, "Alpaca paper account").render("nvda")
    assert "No current position in NVDA (flat)" in text
    assert "- Underweight: open a SHORT at 75% of full size" in text
    assert "rate Hold rather than Underweight or Sell" in text


@pytest.mark.unit
def test_a_held_position_is_described_and_ratings_act_on_it():
    pos = Position("NVDA", 50, 150.0, 140.0, 170.0, 140.0, "2026-11-28")
    text = AccountContext(account(positions=[pos]), {}, P, "paper").render("NVDA")
    assert "long 50 shares at an average 150.00, stop 140.00, target 170.00" in text
    assert "- Underweight: sell half of the long" in text and "- Sell: close the whole long" in text
    short = contract("AMD", "short", P)
    assert "- Buy: cover the whole short" in short and any(l.startswith("- Overweight: cover half of the short if") for l in short)
    assert "no trade (shorting is off)" in "\n".join(contract("AMD", None, replace(P, allow_short=False)))


@pytest.mark.unit
def test_a_working_entry_is_shown_so_the_call_can_keep_or_cancel_it():
    w = {"symbol": "NVDA", "direction": "short", "qty": 56, "limit": 148.69, "stop": 175.19, "target": 104.78, "placed": "2026-12-02"}
    text = AccountContext(account(), {"NVDA": w}, P, "paper").render("NVDA")
    assert "working entry order in NVDA is not yet filled: short 56 at 148.69 limit" in text


@pytest.mark.unit
def test_an_unreadable_broker_means_no_context_not_a_failed_run():
    class Down:
        def account(self):
            raise RuntimeError("503")
    assert account_context(P, Down()) is None


# ------------------------------------------------------ working entry orders
def _plan(decisions, working, policy=P, acct=None):
    markets = {t: mkt() for t in set(decisions) | set(working)}
    return {a["ticker"]: a for a in daily_plan(acct or account(), decisions, markets, policy, TODAY, working=working)["actions"]}


@pytest.mark.unit
def test_a_working_entry_is_kept_when_todays_call_agrees():
    first = evaluate_entry(dec("NVDA", "UNDERWEIGHT"), mkt(), account(), P)
    acts = _plan({"NVDA": dec("NVDA", "UNDERWEIGHT")}, {"NVDA": working_from(first)})
    assert acts["NVDA"]["kind"] == "WORKING" and "today's call agrees" in acts["NVDA"]["summary"]


@pytest.mark.unit
def test_a_working_entry_is_replaced_when_the_levels_change_and_cancelled_when_the_call_does():
    first = evaluate_entry(dec("NVDA", "UNDERWEIGHT"), mkt(), account(), P)
    w = {**working_from(first), "limit": first.order["entry"]["price"] * 1.05}
    acts = _plan({"NVDA": dec("NVDA", "UNDERWEIGHT")}, {"NVDA": w})
    assert acts["NVDA"]["kind"] == "ENTER" and acts["NVDA"]["order"]["replace"] is True
    acts = _plan({"NVDA": dec("NVDA", "HOLD")}, {"NVDA": working_from(first)})
    assert acts["NVDA"]["kind"] == "CANCEL" and acts["NVDA"]["order"]["type"] == "cancel_entry"


@pytest.mark.unit
def test_a_working_entry_waits_for_todays_analysis_instead_of_being_cancelled():
    first = evaluate_entry(dec("NVDA", "UNDERWEIGHT"), mkt(), account(), P)
    acts = _plan({"NVDA": dec("NVDA", "UNDERWEIGHT", day="2026-11-30")}, {"NVDA": working_from(first)})
    assert acts["NVDA"]["kind"] == "WORKING" and "awaiting today's analysis" in acts["NVDA"]["summary"]


@pytest.mark.unit
def test_working_entries_count_against_the_position_cap():
    first = evaluate_entry(dec("NVDA", "UNDERWEIGHT"), mkt(), account(), P)
    acts = _plan({"AMD": dec("AMD", "BUY")}, {"NVDA": working_from(first)}, policy=replace(P, max_open_positions=1))
    assert acts["AMD"]["kind"] == "SIT_OUT" and "open positions" in acts["AMD"]["summary"]
    assert acts["NVDA"]["kind"] == "WORKING"


class Broker:
    def __init__(self):
        self.calls = []

    def open_orders(self):
        return [{"symbol": "NVDA", "client_order_id": "ta-NVDA-1"}]

    def cancel_entries(self, symbols, reason=""):
        self.calls.append(("cancel", tuple(symbols)))
        return list(symbols)

    def submit(self, order):
        self.calls.append(("submit", order["symbol"]))
        return {"event": "entry placed"}


@pytest.mark.unit
def test_execute_cancels_withdrawn_entries_and_replaces_changed_ones_in_that_order():
    b = Broker()
    res = execute_plan(b, {"actions": [
        {"kind": "CANCEL", "ticker": "NVDA", "order": {"type": "cancel_entry", "symbol": "NVDA", "reason": "hold"}},
    ]})
    assert b.calls == [("cancel", ("NVDA",))] and res[0]["status"] == "sent"
    b = Broker()
    execute_plan(b, {"actions": [{"kind": "ENTER", "ticker": "NVDA", "order": {"type": "bracket", "symbol": "NVDA", "replace": True}}]})
    assert b.calls == [("cancel", ("NVDA",)), ("submit", "NVDA")]
    b = Broker()   # without replace, an open entry still blocks a second one
    res = execute_plan(b, {"actions": [{"kind": "ENTER", "ticker": "NVDA", "order": {"type": "bracket", "symbol": "NVDA"}}]})
    assert b.calls == [] and res[0]["status"] == "skipped"


# ------------------------------------------------------ one-way caps
@pytest.mark.unit
def test_net_exposure_cap_limits_a_one_way_book():
    shorts = [Position(t, 100, 100.0, 105.0, 90.0, 105.0, TODAY, side="short") for t in ("A", "B", "C", "D", "E")]  # $50k net short
    acct = account(positions=shorts)
    capped = evaluate_entry(dec("NVDA", "UNDERWEIGHT"), mkt(), acct, replace(P, max_net_exposure_pct=60))
    assert capped.kind == "ENTER" and capped.order["value"] <= 10_000 * 1.03
    assert any("net exposure cap" in c.detail for c in capped.checks if c.rule == "position size")
    longer = evaluate_entry(dec("NVDA", "BUY"), mkt(), acct, replace(P, max_net_exposure_pct=60))
    assert longer.order["value"] > capped.order["value"]   # a long reduces the net short, so it has room


@pytest.mark.unit
def test_sector_cap_blocks_a_fourth_same_side_name_in_one_sector():
    shorts = [Position(t, 10, 100.0, 105.0, 90.0, 105.0, TODAY, side="short") for t in ("NVDA", "AMD", "AVGO")]
    sectors = {"NVDA": "SMH", "AMD": "SMH", "AVGO": "SMH", "MU": "SMH", "MSFT": "XLK"}
    pol = replace(P, max_per_sector=3)
    blocked = evaluate_entry(Decision("MU", "UNDERWEIGHT", TEXT["UNDERWEIGHT"], TODAY), mkt(), account(positions=shorts), pol, sectors)
    assert blocked.kind == "SIT_OUT" and "sector cap" in blocked.summary
    ok = evaluate_entry(Decision("MU", "BUY", TEXT["BUY"], TODAY), mkt(), account(positions=shorts), pol, sectors)
    other = evaluate_entry(Decision("MSFT", "UNDERWEIGHT", TEXT["UNDERWEIGHT"], TODAY), mkt(), account(positions=shorts), pol, sectors)
    assert ok.kind == "ENTER" and other.kind == "ENTER"


@pytest.mark.unit
def test_an_entry_squeezed_below_the_minimum_is_skipped():
    shorts = [Position(t, 100, 100.0, 105.0, 90.0, 105.0, TODAY, side="short") for t in ("A", "B", "C", "D", "E")]  # $50k net short
    pol = replace(P, max_net_exposure_pct=51.5, min_trade_value=2000)
    a = evaluate_entry(dec("NVDA", "UNDERWEIGHT"), mkt(), account(positions=shorts), pol)
    assert a.kind == "SIT_OUT" and "worth placing" in a.summary
    ok = evaluate_entry(dec("NVDA", "UNDERWEIGHT"), mkt(), account(), pol)
    assert ok.kind == "ENTER" and any(c.rule == "worth placing" and c.ok for c in ok.checks)
