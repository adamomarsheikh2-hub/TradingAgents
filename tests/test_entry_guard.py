"""The entry guard: waiting entries cancelled on a hard move or near earnings."""

from datetime import datetime

import pytest

from execution import load_policy
from execution.guard import guard_reasons, trading_days_until

P = load_policy({})
W = {"NEE": {}, "JPM": {}, "XOM": {}}


@pytest.mark.unit
def test_trading_days_skip_the_weekend():
    assert trading_days_until("2026-12-18", "2026-12-18") == 0
    assert trading_days_until("2026-12-18", "2026-12-21") == 1     # Friday to Monday
    assert trading_days_until("2026-12-18", "2026-12-17") is None


@pytest.mark.unit
def test_a_hard_move_either_way_cancels_a_small_one_does_not():
    quotes = {"NEE": {"last": 90.0, "prev_close": 81.0}, "JPM": {"last": 299.0, "prev_close": 301.0},
              "XOM": {"last": 140.0, "prev_close": 150.0}}
    atrs = {"NEE": 2.0, "JPM": 6.0, "XOM": 3.0}
    out = guard_reasons(W, quotes, atrs, {}, P, "2026-12-18")
    assert set(out) == {"NEE", "XOM"} and "+4.5 ATR" in out["NEE"] and "-3.3 ATR" in out["XOM"]


@pytest.mark.unit
def test_earnings_within_a_trading_day_cancels():
    out = guard_reasons(W, {}, {}, {"NEE": "2026-12-21", "JPM": "2027-01-14"}, P, "2026-12-18")
    assert list(out) == ["NEE"] and "in 1 trading day" in out["NEE"]
    assert guard_reasons(W, {}, {}, {"NEE": "2026-12-21"}, P, "2026-12-18", checks=("move",)) == {}


@pytest.mark.unit
def test_the_autopilot_guard_runs_in_market_hours_and_cancels(tmp_path, monkeypatch):
    pytest.importorskip("fastapi")
    from server import autopilot as ap
    from server.trading import MARKET_TZ
    from execution import Market

    class Broker:
        cancelled = []

        def working_entries(self):
            return {"NEE": {"id": "1"}, "JPM": {"id": "2"}}

        def quotes(self, symbols):
            return {"NEE": {"last": 90.0, "prev_close": 81.0}, "JPM": {"last": 300.0, "prev_close": 300.5}}

        def cancel_entries(self, symbols, reason=""):
            self.cancelled += symbols
            return symbols

    broker = Broker()
    monkeypatch.setattr(ap, "make_broker", lambda policy: broker)
    monkeypatch.setattr(ap, "markets_for", lambda s, p, d: ({t: Market(1.0, 2.0, d) for t in s}, []))
    monkeypatch.setattr(ap, "earnings_dates", lambda s, d: {})
    now = [datetime(2026, 12, 18, 10, 0, tzinfo=MARKET_TZ)]
    p = ap.Autopilot(None, env={"EXEC_AUTO": "on"}, now=lambda: now[0], sleep=lambda s: None, state_path=tmp_path / "a.json")
    assert p.guard_due()
    assert p.guard() == ["NEE"] and broker.cancelled == ["NEE"]
    assert not p.guard_due()                     # waits 15 minutes
    now[0] = datetime(2026, 12, 18, 17, 0, tzinfo=MARKET_TZ)
    assert not p.guard_due()                     # market closed
