"""P&L: round-trip trades from fills, daily P&L, and the stats."""

import pytest

from execution.pnl import build_trades, daily, report, stats


def f(sym, side, qty, price, t):
    return {"symbol": sym, "side": side, "qty": qty, "price": price, "time": f"2026-12-{t}T15:00:00Z"}


@pytest.mark.unit
def test_a_short_with_a_partial_cover_then_a_full_cover_is_one_trade():
    fills = [f("AAPL", "sell", 68, 348.66, "07"), f("AAPL", "buy", 34, 340.0, "08"), f("AAPL", "buy", 34, 330.0, "10")]
    [t] = build_trades(fills)
    assert t["side"] == "short" and t["status"] == "closed" and t["qty"] == 68
    assert t["realized"] == pytest.approx((348.66 - 340) * 34 + (348.66 - 330) * 34)
    assert t["exit"] == pytest.approx(335.0) and t["days"] == 3


@pytest.mark.unit
def test_an_open_trade_carries_unrealised_pnl_and_r_from_its_stop():
    [t] = build_trades([f("NVDA", "sell", 62, 131.26, "09")], {"NVDA": 125.14}, initial_stops={"NVDA": 154.11})
    assert t["status"] == "open" and t["unrealized"] == pytest.approx((131.26 - 125.14) * 62, abs=0.01)
    assert t["r"] == pytest.approx((131.26 - 125.14) / (154.11 - 131.26), abs=0.01)


@pytest.mark.unit
def test_a_fill_through_zero_closes_one_trade_and_opens_the_next():
    trades = build_trades([f("TSLA", "buy", 10, 400, "01"), f("TSLA", "sell", 15, 410, "02")], {"TSLA": 405})
    assert [(t["side"], t["status"]) for t in trades] == [("long", "closed"), ("short", "open")]
    assert trades[0]["realized"] == 100 and trades[1]["open_qty"] == 5


@pytest.mark.unit
def test_stats_from_trades_and_the_equity_curve():
    trades = build_trades([f("A", "buy", 10, 100, "01"), f("A", "sell", 10, 110, "02"),
                           f("B", "sell", 10, 100, "01"), f("B", "buy", 10, 104, "03")])
    days = daily([{"d": "2026-12-01", "equity": 100000}, {"d": "2026-12-02", "equity": 100100},
                  {"d": "2026-12-03", "equity": 99960}, {"d": "2026-12-04", "equity": 100060}])
    s = stats(trades, days)
    assert (s["wins"], s["losses"], s["win_rate"]) == (1, 1, 50.0)
    assert s["profit_factor"] == pytest.approx(100 / 40) and s["expectancy"] == 30
    assert s["total_pnl"] == 60 and s["max_drawdown"] == 140
    assert s["best_day"]["pnl"] == 100 and s["worst_day"]["pnl"] == -140
    assert s["long"]["pnl"] == 100 and s["short"]["pnl"] == -40
    assert [x["symbol"] for x in s["by_symbol"]] == ["A", "B"]


@pytest.mark.unit
def test_report_compares_with_the_benchmark_and_reads_r_from_the_journal():
    fills = [f("A", "sell", 10, 100, "01"), f("A", "buy", 10, 95, "03")]
    hist = [{"d": "2026-12-01", "equity": 100000}, {"d": "2026-12-03", "equity": 100050}]
    spy = [{"d": "2026-12-01", "c": 600.0}, {"d": "2026-12-03", "c": 606.0}]
    out = report(fills, hist, {}, [{"event": "closed", "symbol": "A", "at": "2026-12-03T21:00:00+00:00", "r": 1.0}], {}, spy)
    assert out["trades"][0]["r"] == 1.0
    assert out["stats"]["benchmark"]["return_pct"] == 1.0 and out["benchmark"][-1]["equity"] == 101000
