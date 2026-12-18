"""Wrong-side long levels, the two-in-a-row trim, and the market-trend size cut."""

from dataclasses import replace

import pytest

from execution import Account, Decision, Market, Policy, Position
from execution.levels import levels_for
from execution.manage import review_position
from execution.models import EXIT, HOLD, TRIM
from execution.rules import evaluate_entry

TODAY = "2026-11-20"
P = Policy()
ACCOUNT = Account(equity=100_000, cash=100_000, buying_power=100_000, peak_equity=100_000, day_start_equity=100_000)


@pytest.mark.unit
def test_a_long_drops_a_stop_above_its_entry_and_uses_atr():
    text = "**Entry Price**: 100\n**Stop Loss**: 108\n**Price Target**: 95"   # levels written for a short
    lv, _ = levels_for(text, "long", 100.0, 4.0, P)
    assert lv.entry == 100 and lv.stop == 100 - P.fallback_stop_atr * 4 and lv.target > 100


def _long(qty=40):
    return Position("NVDA", qty, 211.0, 202.0, 227.5, 202.0, "2026-11-10", last_analysis="2026-11-15")


@pytest.mark.unit
def test_one_underweight_holds_two_in_a_row_trim():
    m = Market(210.0, 5.0, TODAY, 211.0, 209.0)
    first = review_position(_long(), m, P, Decision("NVDA", "UNDERWEIGHT", "", TODAY, previous_rating="BUY"))
    assert first[0].kind == HOLD
    second = review_position(_long(), m, P, Decision("NVDA", "UNDERWEIGHT", "", TODAY, previous_rating="UNDERWEIGHT"))
    assert second[0].kind == TRIM and second[0].qty == 20
    small = review_position(_long(qty=12), m, P, Decision("NVDA", "UNDERWEIGHT", "", TODAY, previous_rating="SELL"))
    assert small[0].kind == EXIT   # half of $2.5k would leave under $2,000


@pytest.mark.unit
def test_counter_trend_entries_are_half_size():
    d = Decision("NVDA", "BUY", "**Entry Price**: 211\n**Stop Loss**: 202\n**Price Target**: 235", TODAY)
    m = Market(211.0, 5.0, TODAY)
    pol = replace(P, max_position_pct=100, max_net_exposure_pct=0)
    with_trend = evaluate_entry(d, m, ACCOUNT, pol, trend="up")
    against = evaluate_entry(d, m, ACCOUNT, pol, trend="down")
    assert against.qty == pytest.approx(with_trend.qty / 2, abs=1)


@pytest.mark.unit
def test_a_position_with_no_stop_record_uses_its_live_stop():
    pos = Position("NVDA", 10, 100.0, 110.0, None, None, "2026-11-10", side="short")
    assert pos.risk_per_share == 10 and pos.r_multiple(95.0) == 0.5


@pytest.mark.unit
def test_wipe_keeps_the_ran_today_marker(tmp_path, monkeypatch):
    pytest.importorskip("fastapi")
    from server import admin, app as app_module
    from server.autopilot import Autopilot

    pilot = Autopilot(app_module.manager, env={}, state_path=tmp_path / "execution" / "autopilot.json")
    pilot._save({"last_done": "2026-12-17", "attempts": {"2026-12-17": 2}, "log": [{"msg": "x"}], "last_summary": {}})
    (tmp_path / "runs").mkdir()
    (tmp_path / "runs" / "r1.json").write_text("{}")
    monkeypatch.setitem(admin.DEFAULT_CONFIG, "results_dir", str(tmp_path))
    monkeypatch.setitem(admin.DEFAULT_CONFIG, "memory_log_path", str(tmp_path / "memory" / "m.md"))
    monkeypatch.setitem(admin.DEFAULT_CONFIG, "data_cache_dir", str(tmp_path / "cache"))
    monkeypatch.setattr(app_module, "autopilot", pilot)
    monkeypatch.setenv("RUN_PIN", "123456")
    admin.wipe("123456")
    assert not (tmp_path / "runs").exists() and pilot.state()["last_done"] == "2026-12-17" and pilot.state()["log"] == []
