"""HTTP API and page: start an analysis, follow its agents live, read the report.

    uvicorn server.app:app --host 0.0.0.0 --port $PORT

Set APP_PASSWORD to require it for starting runs: a public URL otherwise lets
anyone spend the LLM key.
"""

import asyncio
import hmac
import json
import logging
import os
from datetime import date
from pathlib import Path

from fastapi import FastAPI, Header, HTTPException
from fastapi.responses import FileResponse, HTMLResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from tradingagents.default_config import DEFAULT_CONFIG

from .runs import ANALYST_KEYS, RunManager

logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"))

STATIC = Path(__file__).parent / "static"
app = FastAPI(title="TradingAgents")
app.mount("/static", StaticFiles(directory=STATIC), name="static")


@app.middleware("http")
async def revalidate_static(request, call_next):
    """Browsers check the page's files on every load, so a deploy shows at once."""
    response = await call_next(request)
    if request.url.path == "/" or request.url.path.startswith("/static/"):
        response.headers["Cache-Control"] = "no-cache"
    return response
manager = RunManager()


class RunRequest(BaseModel):
    ticker: str
    trade_date: str | None = None
    analysts: list[str] | None = None


def _check_password(supplied: str | None) -> None:
    expected = os.getenv("APP_PASSWORD")
    if expected and not hmac.compare_digest((supplied or "").encode(), expected.encode()):
        raise HTTPException(401, "wrong or missing password")


def _get_run(run_id: str):
    run = manager.runs.get(run_id)
    if run is None:
        raise HTTPException(404, "no such run")
    return run


@app.get("/", response_class=HTMLResponse)
def index():
    return (STATIC / "index.html").read_text(encoding="utf-8")


@app.get("/health")
def health():
    return {"ok": True}


@app.get("/api/config")
def config():
    from tradingagents import __version__

    from .runs import _vendor_overrides

    vendors = _vendor_overrides(DEFAULT_CONFIG.copy())
    return {
        "version": __version__,
        "data_vendors": vendors["data_vendors"],
        "tool_vendors": vendors["tool_vendors"],
        "max_debate_rounds": DEFAULT_CONFIG.get("max_debate_rounds"),
        "max_risk_rounds": DEFAULT_CONFIG.get("max_risk_discuss_rounds"),
        "provider": DEFAULT_CONFIG.get("llm_provider"),
        "quick_model": DEFAULT_CONFIG.get("quick_think_llm"),
        "deep_model": DEFAULT_CONFIG.get("deep_think_llm"),
        "analysts": list(ANALYST_KEYS),
        "password_required": bool(os.getenv("APP_PASSWORD")),
        "today": date.today().isoformat(),
    }


@app.get("/api/runs")
def list_runs():
    runs = sorted(manager.runs.values(), key=lambda r: r.created, reverse=True)
    return [r.summary() for r in runs]


@app.get("/api/decisions")
def list_decisions():
    """Every finished run's final decision, newest first."""
    out = []
    for run in sorted(manager.runs.values(), key=lambda r: r.created, reverse=True):
        decision = next((e for e in reversed(run.events) if e["type"] == "decision"), None)
        if decision:
            out.append({**run.summary(), "decision": decision.get("text", ""), "decided": decision["t"]})
    return out


@app.post("/api/runs", status_code=201)
def start_run(body: RunRequest, x_app_password: str | None = Header(default=None)):
    _check_password(x_app_password)
    try:
        run = manager.start(body.ticker, body.trade_date or date.today().isoformat(), body.analysts)
    except RuntimeError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return run.summary()


@app.get("/api/runs/{run_id}")
def get_run(run_id: str):
    run = _get_run(run_id)
    return {**run.summary(), "events": run.events}


@app.get("/api/runs/{run_id}/events")
async def stream_events(run_id: str, since: int = 0,
                        last_event_id: str | None = Header(default=None)):
    """Server-sent events: every event from ``since`` on, then live ones until the run ends.

    A browser reconnecting sends Last-Event-ID, and resumes after it.
    """
    run = _get_run(run_id)
    if last_event_id and last_event_id.isdigit():
        since = int(last_event_id) + 1

    async def feed():
        index = since
        while True:
            events = await asyncio.to_thread(run.wait_for, index, 15.0)
            for event in events:
                yield f"id: {event['seq']}\ndata: {json.dumps(event, default=str)}\n\n"
            index += len(events)
            if not events:
                yield ": keep-alive\n\n"
            if run.status in ("done", "error") and index >= len(run.events):
                return

    return StreamingResponse(feed(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.get("/api/prices")
def prices(ticker: str, days: int = 160):
    """Daily bars up to today, for the charts: the run's date is marked client-side,
    so what happened after a decision shows to the right of it."""
    import math

    from tradingagents.dataflows.config import run_config
    from tradingagents.dataflows.vendors.yahoo.ohlcv import load_ohlcv

    with run_config(DEFAULT_CONFIG.copy()):
        try:
            df = load_ohlcv(ticker.strip().upper(), date.today().isoformat())
        except Exception as exc:   # no data, bad symbol, vendor down: the page shows an empty chart
            raise HTTPException(404, f"no prices for {ticker}: {exc}") from exc
    df = df.tail(max(20, min(days, 1000)))

    def num(v):
        return None if v is None or (isinstance(v, float) and math.isnan(v)) else round(float(v), 4)

    return [{"d": str(r["Date"])[:10], "o": num(r["Open"]), "h": num(r["High"]), "l": num(r["Low"]),
             "c": num(r["Close"]), "v": num(r.get("Volume"))} for _, r in df.iterrows()]


def _broker(pol):
    from pathlib import Path

    from execution import broker_for

    try:
        return broker_for(pol, Path(DEFAULT_CONFIG["results_dir"]) / "execution")
    except Exception as exc:   # live locked, keys missing
        raise HTTPException(409, str(exc)) from exc


@app.get("/api/broker")
def broker_status():
    """Which broker the plan runs on, and whether it answers."""
    from execution import load_policy

    pol = load_policy()
    broker = _broker(pol)
    if not hasattr(broker, "status"):
        return {"broker": "local", "detail": "simulated paper book on disk; orders are journalled, not filled",
                "journal": broker.journal()[-30:]}
    try:
        return {**broker.status(), "journal": broker.journal()[-30:]}
    except Exception as exc:
        raise HTTPException(502, f"broker: {exc}") from exc


@app.post("/api/execute")
def execute(x_app_password: str | None = Header(default=None)):
    """Send today's plan to the broker. Needs APP_PASSWORD to be set and given:
    a public page must never be able to place orders."""
    if not os.getenv("APP_PASSWORD"):
        raise HTTPException(403, "Set APP_PASSWORD in Railway before orders can be sent from this page.")
    _check_password(x_app_password)
    from execution import load_policy
    from execution.execute import execute_plan

    pol = load_policy()
    result = plan()
    results = execute_plan(_broker(pol), result)
    return {"date": result["date"], "broker": pol.broker, "results": results}


@app.get("/api/policy")
def policy():
    from execution import load_policy

    return load_policy().to_dict()


@app.get("/api/plan")
def plan():
    """Today's trading plan from the latest decisions and the paper account. A dry
    run: nothing is sent to a broker."""
    from execution import Decision, Market, daily_plan, load_policy
    from execution.levels import atr
    from tradingagents.dataflows.config import run_config
    from tradingagents.dataflows.vendors.yahoo.ohlcv import load_ohlcv

    pol = load_policy()
    broker = _broker(pol)
    try:
        account = broker.account()
    except Exception as exc:   # bad keys, Alpaca down: say so on the page
        raise HTTPException(502, f"broker: {exc}") from exc

    latest: dict[str, Decision] = {}
    for run in sorted(manager.runs.values(), key=lambda r: r.created):
        d = next((e for e in reversed(run.events) if e["type"] == "decision"), None)
        if d:
            latest[run.ticker] = Decision(run.ticker, str(d.get("rating") or "").upper(), d.get("text", ""), run.trade_date, run.id)

    today = date.today().isoformat()
    markets, missing = {}, []
    with run_config(DEFAULT_CONFIG.copy()):
        for ticker in set(latest) | {p.ticker for p in account.positions}:
            try:
                df = load_ohlcv(ticker, today).tail(60)
                bars = [{"h": float(r["High"]), "l": float(r["Low"]), "c": float(r["Close"])} for _, r in df.iterrows()]
                last = bars[-1]
                markets[ticker] = Market(last["c"], atr(bars, pol.atr_period), today, last["h"], last["l"])
            except Exception:   # a symbol with no prices is reported, not fatal
                missing.append(ticker)
    result = daily_plan(account, latest, markets, pol, today)
    result["missing_prices"] = missing
    result["account"] = {"equity": account.equity, "buying_power": account.buying_power, "peak_equity": account.peak_equity,
                         "positions": len(account.positions), "halted": account.halted}
    result["policy"] = pol.to_dict()
    return result


@app.get("/api/diag/news")
def diag_news(ticker: str = "NVDA", days: int = 7, x_app_password: str | None = Header(default=None)):
    """Fetch ticker news through the configured vendor chain, as the News Analyst would.

    Costs no LLM call, so it checks the news sources on the deployed service.
    """
    _check_password(x_app_password)
    from datetime import timedelta

    from tradingagents.dataflows.config import run_config
    from tradingagents.dataflows.router import get_vendor, route_to_vendor

    from .runs import _vendor_overrides

    config = _vendor_overrides(DEFAULT_CONFIG.copy())
    end = date.today()
    start = end - timedelta(days=max(1, min(days, 60)))
    with run_config(config):
        chain = get_vendor("news_data", "get_news")
        text = route_to_vendor("get_news", ticker.strip().upper(), start.isoformat(), end.isoformat())
    headlines = [line[4:] for line in text.splitlines() if line.startswith("### ")]
    return {"chain": chain, "window": [start.isoformat(), end.isoformat()],
            "source": "google_news" if "(Google News)" in text else "other",
            "articles": len(headlines), "headlines": headlines[:10], "head": text[:300]}


@app.get("/api/runs/{run_id}/report")
def report(run_id: str):
    run = _get_run(run_id)
    if not run.report_dir:
        raise HTTPException(404, "report not ready")
    page = Path(run.report_dir) / "complete_report.html"
    if not page.exists():
        raise HTTPException(404, "report not found")
    return FileResponse(page, media_type="text/html")
