"""The supply chain: maps, the daily scan (offline), the analyst's labels, and the trading gate."""

from dataclasses import replace

import pytest
from langchain_core.messages import AIMessage

from execution import Account, Decision, Market, Policy, Position
from execution.manage import review_position
from execution.rules import evaluate_entry
from tradingagents.supplychain import CHAINS, chain_for, parse_labels, scan

TODAY = "2026-12-01"
P = Policy(max_position_pct=100, allow_short=True)
TEXT = "**Rating**: Buy\n**Entry Price**: 100\n**Stop Loss**: 96\n**Price Target**: 110"


def account(**kw):
    base = {"equity": 100_000, "cash": 100_000, "buying_power": 200_000, "peak_equity": 100_000, "day_start_equity": 100_000}
    return Account(**{**base, **kw})


def mkt(price=100.0, atr=2.0):
    return Market(price=price, atr=atr, date=TODAY, high=price, low=price)


def dec(rating="BUY", chain="", text=TEXT):
    return Decision("NVDA", rating, text, TODAY, "r1", chain_risk=chain)


# ------------------------------------------------------------------- maps
@pytest.mark.unit
def test_every_traded_ticker_has_a_chain_with_themes_and_a_benchmark():
    for t in ("NVDA", "MSFT", "AAPL", "AMZN", "GOOGL", "META", "AVGO", "TSLA", "AMD", "JPM", "LLY", "XOM",
              "CAT", "PG", "NEE", "FCX", "PLD"):
        c = chain_for(t)
        assert c and c.benchmark and c.themes and len(c.members) >= 10, t
    assert chain_for("nvda") is CHAINS["NVDA"] and chain_for("BTC-USD") is None
    assert any(m.region == "Taiwan" and m.symbol.endswith(".TW") for m in CHAINS["NVDA"].members)


@pytest.mark.unit
def test_big_tech_is_one_sector_and_the_rest_go_by_benchmark():
    from server.trading import sectors
    s = sectors(["NVDA", "AAPL", "GOOGL", "AMZN", "META", "JPM", "XOM", "CAT", "PG", "NEE", "FCX", "PLD", "BTC-USD"])
    assert {s[t] for t in ("NVDA", "AAPL", "GOOGL", "AMZN", "META")} == {"BIG_TECH"}
    assert [s[t] for t in ("JPM", "XOM", "CAT", "PG", "NEE", "FCX", "PLD")] == ["XLF", "XLE", "XLI", "XLP", "XLU", "XLB", "XLRE"]
    assert "BTC-USD" not in s


# ----------------------------------------------------------------- labels
@pytest.mark.unit
def test_labels_are_read_from_the_close_of_the_report():
    assert parse_labels("...\nSupply-chain risk: HIGH\nChain signal: ADVERSE") == ("HIGH", "ADVERSE")
    assert parse_labels("risk was LOW last week.\nSupply-chain risk: low\nSupply chain risk: **CRITICAL**\nChain signal: neutral") == ("CRITICAL", "NEUTRAL")
    assert parse_labels("nothing here") == ("", "")


# -------------------------------------------------------------- the scan
def _stats(sym, ret1=0.5, z1=0.3, ret5=1.0):
    return {"symbol": sym, "date": TODAY, "last": 10, "ret1": ret1, "ret5": ret5, "ret20": 2.0, "z1": z1,
            "from_high": -10.0, "from_low": 20.0, "spark": [1, 2], "stale_days": 0}


@pytest.fixture
def offline(tmp_path, monkeypatch):
    monkeypatch.setattr(scan, "cache_dir", lambda as_of: tmp_path)
    prices = {"TSM": _stats("TSM", ret1=-9.0, z1=-4.2, ret5=-12.0)}
    monkeypatch.setattr(scan, "_prices", lambda s, d: prices.get(s, _stats(s)))
    news = {scan.member_query(next(m for m in CHAINS["NVDA"].members if m.symbol == "ASML")): [{"title": "US weighs ASML export curbs", "source": "Reuters", "date": TODAY, "level": "severe"},
                       {"title": "ASML hosts investor day", "source": "PR", "date": TODAY, "level": None}]}
    monkeypatch.setattr(scan, "_news", lambda q, d: news.get(q, []))
    return tmp_path


@pytest.mark.unit
def test_the_brief_flags_unusual_moves_and_disruption_headlines(offline):
    b = scan.build_brief("NVDA", TODAY)
    tsm = next(m for m in b["members"] if m["symbol"] == "TSM")
    asml = next(m for m in b["members"] if m["symbol"] == "ASML")
    assert any("unusual daily move" in f["text"] and f["level"] == "severe" for f in tsm["flags"])
    assert any("lagging SMH" in f["text"] for f in tsm["flags"])
    assert [h["title"] for h in asml["headlines"]] == ["US weighs ASML export curbs"]   # unflagged news is left out
    assert b["alarm"] == "ALERT" and any("TSM" in r for r in b["alarm_reasons"])
    assert scan.upstream("Foundry & packaging") and not scan.upstream("Customers") and not scan.upstream("EV rivals")
    text = scan.render_brief(b)
    assert "Supply-chain brief for NVDA" in text and "US weighs ASML export curbs" in text and "## Geopolitics" in text
    assert (offline / "brief_NVDA.json").exists()   # cached for the next ticker on the same chain


@pytest.mark.unit
def test_company_searches_stay_on_the_business():
    eaton = next(m for m in CHAINS["NVDA"].members if m.symbol == "ETN")
    q = scan.member_query(eaton)
    assert q.startswith('"Eaton" (') and "ETN" in q and "stock" in q
    tsmc_tw = next(m for m in CHAINS["NVDA"].members if m.symbol == "2330.TW")
    assert "2330" not in scan.member_query(tsmc_tw)


@pytest.mark.unit
def test_headlines_are_classified_by_severity():
    assert scan._classify("Taiwan earthquake halts production at fabs") == "severe"
    assert scan._classify("Micron warns of memory shortages") == "moderate"
    assert scan._classify("Rivian recalls 1,619 vehicles") == "moderate"
    assert scan._classify("Strike Warfare: Battle Fury for Windows") is None
    assert scan._classify("Samsung union strike halts chip lines") == "severe"
    assert scan._classify("Applied Materials raises guidance") == "positive"
    assert scan._classify("Nvidia unveils new GPU") is None


# ------------------------------------------------------------ the analyst
class FakeLLM:
    def __init__(self, *replies):
        self.replies = list(replies)
        self.prompts = []

    def invoke(self, messages):
        self.prompts.append(messages)
        return AIMessage(content=self.replies.pop(0))


def _state():
    return {"company_of_interest": "NVDA", "trade_date": TODAY, "messages": [], "asset_type": "stock",
            "instrument_context": "NVDA is NVIDIA Corporation."}


@pytest.mark.unit
def test_the_analyst_reads_the_brief_and_keeps_its_labels(offline):
    from tradingagents.agents.analysts.supply_chain_analyst import create_supply_chain_analyst

    llm = FakeLLM("Chain health: strained.\n\nSupply-chain risk: HIGH\nChain signal: ADVERSE")
    out = create_supply_chain_analyst(llm)(_state())
    assert parse_labels(out["supply_chain_report"]) == ("HIGH", "ADVERSE")
    assert "US weighs ASML export curbs" in str(llm.prompts[0])


@pytest.mark.unit
def test_missing_labels_are_added_and_an_empty_reply_is_retried(offline):
    from tradingagents.agents.analysts.supply_chain_analyst import create_supply_chain_analyst

    out = create_supply_chain_analyst(FakeLLM("", "Chain looks fine."))(_state())
    assert out["supply_chain_report"].startswith("Chain looks fine.")
    assert parse_labels(out["supply_chain_report"]) == ("ELEVATED", "NEUTRAL")


# --------------------------------------------------------------- the gate
@pytest.mark.unit
def test_critical_chain_risk_blocks_new_longs_but_not_shorts():
    a = evaluate_entry(dec("BUY", "CRITICAL"), mkt(), account(), P)
    assert a.kind == "SIT_OUT" and "supply chain" in {c.rule for c in a.checks if not c.ok}
    short = evaluate_entry(dec("SELL", "CRITICAL", text="**Rating**: Sell"), mkt(), account(), P)
    assert short.kind == "ENTER", [c for c in short.checks if not c.ok]


@pytest.mark.unit
def test_high_chain_risk_halves_a_long_and_the_gate_can_be_turned_off():
    full = evaluate_entry(dec("BUY", "LOW"), mkt(), account(), P)
    half = evaluate_entry(dec("BUY", "HIGH"), mkt(), account(), P)
    off = evaluate_entry(dec("BUY", "CRITICAL"), mkt(), account(), replace(P, chain_gate=False))
    assert full.kind == half.kind == off.kind == "ENTER"
    assert half.qty == pytest.approx(full.qty * P.chain_high_size, abs=1)
    assert off.qty == full.qty


@pytest.mark.unit
def test_no_chain_read_passes():
    a = evaluate_entry(dec("BUY", ""), mkt(), account(), P)
    assert a.kind == "ENTER"
    assert any(c.rule == "supply chain" and "no supply-chain read" in c.detail for c in a.checks)


def _long(**kw):
    base = {"ticker": "NVDA", "qty": 100, "avg_price": 99.0, "stop": 94.0, "target": 120.0, "initial_stop": 94.0,
            "opened": "2026-11-25", "last_analysis": "2026-11-30"}
    return Position(**{**base, **kw})


@pytest.mark.unit
def test_critical_chain_risk_closes_an_open_long():
    acts = review_position(_long(), mkt(), P, dec("HOLD", "CRITICAL", text="**Rating**: Hold"))
    assert acts[0].kind == "EXIT" and acts[0].order["reason"] == "supply-chain risk"


@pytest.mark.unit
def test_high_chain_risk_tightens_an_open_longs_stop_only_upward():
    acts = review_position(_long(), mkt(), P, dec("HOLD", "HIGH", text="**Rating**: Hold"))
    move = next(a for a in acts if a.kind == "MOVE_STOP")
    assert move.order["stop"] == pytest.approx(100 - P.chain_high_trail_atr * 2.0)
    calm = review_position(_long(), mkt(), P, dec("HOLD", "LOW", text="**Rating**: Hold"))
    assert not any(a.kind == "MOVE_STOP" for a in calm)


@pytest.mark.unit
def test_a_short_is_not_touched_by_chain_risk():
    pos = _long(side="short", avg_price=101.0, stop=106.0, initial_stop=106.0, target=90.0)
    acts = review_position(pos, mkt(), P, dec("HOLD", "CRITICAL", text="**Rating**: Hold"))
    assert not any(a.kind in ("EXIT", "MOVE_STOP") for a in acts)
