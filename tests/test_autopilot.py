"""The autopilot's schedule and its nightly cycle, with a fake manager, broker and plan."""

from datetime import datetime

import pytest

pytest.importorskip("fastapi")

from server import autopilot as ap  # noqa: E402
from server.trading import MARKET_TZ  # noqa: E402

ON = {"EXEC_AUTO": "on", "EXEC_AUTO_TIME": "16:30"}


def at(y, mo, d, h, mi):
    return lambda: datetime(y, mo, d, h, mi, tzinfo=MARKET_TZ)


FRI_AFTER = at(2026, 11, 20, 17, 0)    # Friday after the close
FRI_BEFORE = at(2026, 11, 20, 15, 0)
SAT = at(2026, 11, 21, 17, 0)


class FakeRun:
    def __init__(self, ticker):
        self.id, self.ticker, self.status, self.rating, self.error = f"r-{ticker}", ticker, "done", "BUY", None


class FakeManager:
    def __init__(self, busy=0):
        self.started, self.busy = [], busy

    def start(self, ticker, day, analysts):
        if self.busy:
            self.busy -= 1
            raise RuntimeError("an analysis is already running")
        self.started.append((ticker, day))
        return FakeRun(ticker)


class FakeBroker:
    def __init__(self, trading_day=True):
        self.calls, self.trading_day = [], trading_day

    def is_trading_day(self, day):
        return self.trading_day

    def sync(self, entry_ttl_days):
        self.calls.append("sync")

    def note_analysis(self, ticker, day, price):
        self.calls.append(("note", ticker, price))


@pytest.fixture
def pilot(tmp_path, monkeypatch):
    broker = FakeBroker()
    plans = iter([
        {"analyse": ["NVDA", "AAPL"], "actions": [], "prices": {}, "account": {"equity": 100000}},
        {"analyse": [], "actions": [{"kind": "ENTER", "ticker": "NVDA", "summary": "Buy 10 NVDA"}],
         "prices": {"NVDA": 150.0, "AAPL": 230.0}, "account": {"equity": 100000}},
    ])
    monkeypatch.setattr(ap, "make_broker", lambda policy: broker)
    monkeypatch.setattr(ap, "build_plan", lambda *a, **k: next(plans))

    def fake_execute(b, plan):
        b.calls.append("execute")
        return [{"symbol": "NVDA", "kind": "ENTER", "status": "sent", "detail": {"event": "entry placed"}}]

    monkeypatch.setattr(ap, "execute_plan", fake_execute)
    # The chain scan fetches prices and news; the cycle tests run without it.
    monkeypatch.setattr(ap.Autopilot, "_scan_chains", lambda self, tickers, day: {})

    def make(now=FRI_AFTER, env=ON, manager=None):
        return ap.Autopilot(manager or FakeManager(), env=env, now=now, sleep=lambda s: None,
                            state_path=tmp_path / "autopilot.json"), broker
    return make


@pytest.mark.unit
def test_runs_only_when_on_on_weekdays_after_the_close_and_once(pilot):
    assert not pilot(env={})[0].due()
    assert not pilot(now=FRI_BEFORE)[0].due()
    assert not pilot(now=SAT)[0].due()
    p, _ = pilot()
    assert p.due()
    p.cycle()
    assert not p.due()


@pytest.mark.unit
def test_a_cycle_syncs_analyses_executes_then_marks_the_analyses(pilot):
    manager = FakeManager()
    p, broker = pilot(manager=manager)
    summary = p.cycle()
    assert manager.started == [("NVDA", "2026-11-20"), ("AAPL", "2026-11-20")]
    assert broker.calls[0] == "sync"
    # Analyses are recorded only after the plan has acted on them.
    assert broker.calls.index("execute") < broker.calls.index(("note", "NVDA", 150.0))
    assert summary["orders"][0]["status"] == "sent" and p.state()["last_done"] == "2026-11-20"


@pytest.mark.unit
def test_waits_for_a_run_already_in_progress(pilot):
    manager = FakeManager(busy=2)
    p, _ = pilot(manager=manager)
    p.cycle()
    assert [t for t, _ in manager.started] == ["NVDA", "AAPL"]


@pytest.mark.unit
def test_market_holidays_are_skipped(pilot, monkeypatch):
    p, broker = pilot()
    broker.trading_day = False
    assert p.cycle() == {"skipped": "market holiday"}
    assert "execute" not in broker.calls and p.state()["last_done"] == "2026-11-20"


@pytest.mark.unit
def test_attempts_are_capped_so_a_broken_broker_cannot_loop(pilot, monkeypatch):
    p, _ = pilot()
    monkeypatch.setattr(ap, "build_plan", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("alpaca down")))
    for _ in range(ap.MAX_ATTEMPTS):
        assert p.due()
        with pytest.raises(RuntimeError):
            p.cycle()
    assert not p.due()


@pytest.mark.unit
def test_next_run_is_tonight_or_the_next_weekday(pilot):
    assert pilot(now=FRI_BEFORE)[0].next_run().startswith("2026-11-20T16:30")
    assert pilot(now=SAT)[0].next_run().startswith("2026-11-23T16:30")
    assert pilot(env={})[0].next_run() is None


@pytest.mark.unit
def test_tickers_whose_supply_chain_raised_an_alarm_are_analysed_first(pilot, monkeypatch):
    manager = FakeManager()
    p, _ = pilot(manager=manager)
    monkeypatch.setattr(ap.Autopilot, "_scan_chains", lambda self, tickers, day: {"NVDA": "CALM", "AAPL": "ALERT"})
    p.cycle()
    assert [t for t, _ in manager.started] == ["AAPL", "NVDA"]
    assert any("supply chains scanned" in entry["msg"] and "AAPL ALERT" in entry["msg"] for entry in p.state()["log"])


@pytest.mark.unit
def test_run_now_is_one_extra_cycle_that_leaves_the_normal_one(pilot):
    manager = FakeManager()
    p, _ = pilot(now=FRI_BEFORE, env={**ON, "EXEC_RUN_NOW": "2026-11-19"}, manager=manager)
    assert p.run_now() == "2026-11-19" and not p.due()
    p.cycle(p.run_now())
    assert manager.started[0] == ("NVDA", "2026-11-19")
    assert p.run_now() is None and p.state().get("last_done") is None
    later, _ = pilot(env={**ON, "EXEC_RUN_NOW": "2026-11-19"})
    assert later.run_now() is None and later.due()
