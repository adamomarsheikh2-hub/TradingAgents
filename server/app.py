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
    return {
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


@app.get("/api/runs/{run_id}/report")
def report(run_id: str):
    run = _get_run(run_id)
    if not run.report_dir:
        raise HTTPException(404, "report not ready")
    page = Path(run.report_dir) / "complete_report.html"
    if not page.exists():
        raise HTTPException(404, "report not found")
    return FileResponse(page, media_type="text/html")
