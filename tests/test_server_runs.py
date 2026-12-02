"""The web service's run events, from a whole scripted run with no network."""

from __future__ import annotations

import copy
from pathlib import Path

import pytest

pytest.importorskip("fastapi")

from server import runs as server_runs  # noqa: E402
from tests.test_graph_end_to_end import TRADE_DATE, ScriptedModel, _Client, offline  # noqa: E402,F401
from tradingagents.default_config import DEFAULT_CONFIG  # noqa: E402
from tradingagents.graph import trading_graph  # noqa: E402


@pytest.mark.unit
def test_vendor_chains_come_from_the_environment(monkeypatch):
    monkeypatch.setenv("TRADINGAGENTS_TOOL_VENDOR_GET_NEWS", "alpha_vantage,yfinance")
    monkeypatch.setenv("TRADINGAGENTS_VENDOR_MACRO_DATA", "fred")
    monkeypatch.setenv("TRADINGAGENTS_VENDOR_NEWS_DATA", "")   # an empty slot changes nothing

    config = server_runs._vendor_overrides(copy.deepcopy(DEFAULT_CONFIG))

    assert config["tool_vendors"]["get_news"] == "alpha_vantage,yfinance"
    assert config["data_vendors"]["macro_data"] == "fred"
    assert config["data_vendors"]["news_data"] == DEFAULT_CONFIG["data_vendors"]["news_data"]


@pytest.mark.unit
def test_a_run_streams_every_agent_and_ends_with_a_saved_report(tmp_path, monkeypatch, offline):  # noqa: F811
    cfg = copy.deepcopy(DEFAULT_CONFIG)
    cfg.update(results_dir=str(tmp_path / "results"), data_cache_dir=str(tmp_path / "cache"),
               memory_log_path=str(tmp_path / "log.md"))
    monkeypatch.setattr(server_runs, "DEFAULT_CONFIG", cfg)
    model = ScriptedModel(structured=True)
    monkeypatch.setattr(trading_graph, "create_tier_client", lambda config, tier, **k: _Client(model))

    class Ctx:
        def render(self, ticker):
            return f"Portfolio at the analysis date: no current position in {ticker} (flat)."

    manager = server_runs.RunManager(tmp_path / "runs", context_for=Ctx)
    run = server_runs.Run(id="t", ticker="NVDA", trade_date=TRADE_DATE,
                          analysts=list(server_runs.ANALYST_KEYS))
    manager._execute(run, "stock")

    assert run.status == "done", run.error
    assert run.rating == "Overweight"
    types = [e["type"] for e in run.events]
    assert types[0] == "run_started" and types[-1] == "run_finished"
    assert run.finished and set(run.stats) == {"llm_calls", "tool_calls", "tokens_in", "tokens_out"}
    assert run.stats["tool_calls"] > 0 and "stats" in types
    done = {e["agent"] for e in run.events if e["type"] == "agent_done"}
    assert {"Market Analyst", "Sentiment Analyst", "News Analyst", "Fundamentals Analyst",
            "Bull Researcher", "Bear Researcher", "Research Manager", "Trader",
            "Aggressive Analyst", "Conservative Analyst", "Neutral Analyst",
            "Portfolio Manager", "Supply Chain Analyst"} <= done
    # The decision agents were told the account, and the page can show what they were told.
    told = [e for e in run.events if e["type"] == "account_context"]
    assert told and "no current position in NVDA (flat)" in told[0]["text"]
    # The Supply Chain Analyst's closing labels reach the plan as their own event.
    chain = [e for e in run.events if e["type"] == "chain_risk"]
    assert len(chain) == 1 and chain[0]["level"] in ("LOW", "ELEVATED", "HIGH", "CRITICAL")
    working = {e["agent"] for e in run.events if e["type"] == "agent_working"}
    assert done - {"Memory Log"} <= working
    assert {e["agent"] for e in run.events if e["type"] == "tool_call"} >= {"Market Analyst"}
    assert (tmp_path / "results").exists() and run.report_dir
    assert (Path(run.report_dir) / "complete_report.html").exists()

    # A finished run outlives the process: the next one loads it, events and all.
    reloaded = server_runs.RunManager(tmp_path / "runs").runs["t"]
    assert reloaded.status == "done" and reloaded.rating == "Overweight"
    assert reloaded.events == run.events


@pytest.mark.unit
def test_only_tickers_with_a_mapped_chain_get_the_supply_chain_analyst(tmp_path, monkeypatch):
    monkeypatch.setattr(server_runs.RunManager, "_execute", lambda self, run, asset_type: None)
    manager = server_runs.RunManager(tmp_path / "runs")
    assert "supply_chain" in manager.start("NVDA", TRADE_DATE, None).analysts
    for r in manager.runs.values():
        r.status = "done"
    assert "supply_chain" not in manager.start("PLTR", TRADE_DATE, None).analysts


@pytest.mark.unit
def test_the_plan_reads_the_chain_risk_level_of_each_decision():
    from server.trading import latest_decisions

    class R:
        ticker, trade_date, id, created = "NVDA", TRADE_DATE, "x", 1.0
        events = [{"type": "chain_risk", "level": "HIGH", "signal": "ADVERSE"},
                  {"type": "decision", "rating": "Buy", "text": "**Rating**: Buy"}]

    class M:
        runs = {"x": R()}

    assert latest_decisions(M())["NVDA"].chain_risk == "HIGH"
