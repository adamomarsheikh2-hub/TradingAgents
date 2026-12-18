"""Archive everything, then wipe it: for a clean restart.

GET  /api/admin/archive  one zip: every run, report, decision, the trade book,
                         the autopilot log, the agents' memory, plus live
                         snapshots of the account, positions, orders, fills,
                         equity curve and P&L.
POST /api/admin/wipe     deletes the runs, reports, trade book, autopilot state
                         and memory (needs the run PIN). Price caches are kept.
                         The Alpaca paper account itself is reset in Alpaca.
"""

import json
import shutil
import tempfile
import zipfile
from datetime import datetime
from pathlib import Path

from fastapi import APIRouter, Header, HTTPException
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask

from tradingagents.default_config import DEFAULT_CONFIG

router = APIRouter()


def _snapshots(app_module) -> dict:
    """Live reads, each one allowed to fail without spoiling the archive."""
    out = {}
    reads = {
        "broker.json": lambda: app_module.broker_status(),
        "pnl_1year.json": lambda: app_module.pnl("1A"),
        "equity_1year.json": lambda: app_module.equity("1A"),
        "decisions.json": lambda: app_module.list_decisions(),
        "runs.json": lambda: app_module.list_runs(),
        "autopilot.json": lambda: app_module.autopilot_status(),
        "policy.json": lambda: app_module.policy(),
        "plan.json": lambda: app_module.plan(),
        "llm.json": lambda: app_module.llm_spend(),
    }
    for name, read in reads.items():
        try:
            out[name] = read()
        except Exception as exc:
            out[name] = {"error": f"{type(exc).__name__}: {exc}"}
    try:   # raw Alpaca records, beyond what the pages show
        from execution import load_policy

        b = app_module._broker(load_policy())
        for name, read in (("alpaca_positions.json", b.positions), ("alpaca_orders.json", b.orders),
                           ("alpaca_fills.json", b.fills), ("alpaca_journal.json", b.journal)):
            try:
                out[name] = read()
            except Exception as exc:
                out[name] = {"error": f"{type(exc).__name__}: {exc}"}
    except Exception as exc:
        out["alpaca_error.json"] = {"error": f"{type(exc).__name__}: {exc}"}
    return out


def _stores() -> list[Path]:
    """What a wipe deletes (and an archive copies)."""
    results = Path(DEFAULT_CONFIG["results_dir"])
    memory = Path(DEFAULT_CONFIG["memory_log_path"])
    paths = [results, memory.parent if memory.parent.name == "memory" else memory]
    paths = [p for p in paths if p.exists()]
    # A store inside another is covered by it: don't visit it twice.
    return [p for p in paths if not any(o != p and p.resolve().is_relative_to(o.resolve()) for o in paths)]


@router.get("/api/admin/archive")
def archive(x_app_password: str | None = Header(default=None)):
    from . import app as app_module

    app_module._check_password(x_app_password, required=True)

    stamp = datetime.now().strftime("%Y-%m-%d_%H%M")
    tmp = Path(tempfile.mkdtemp())
    zpath = tmp / f"tradingagents-archive-{stamp}.zip"
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in _snapshots(app_module).items():
            z.writestr(f"snapshot/{name}", json.dumps(data, indent=2, default=str))
        for root in _stores():
            cache = Path(DEFAULT_CONFIG["data_cache_dir"]).resolve()
            files = [root] if root.is_file() else [p for p in root.rglob("*")
                                                    if p.is_file() and not p.resolve().is_relative_to(cache)]
            for f in files:
                z.write(f, f"files/{root.name}/{f.relative_to(root) if root.is_dir() else f.name}")
    return FileResponse(zpath, filename=zpath.name, media_type="application/zip",
                        background=BackgroundTask(shutil.rmtree, tmp, ignore_errors=True))


@router.post("/api/admin/wipe")
def wipe(x_app_password: str | None = Header(default=None)):
    from . import app as app_module

    app_module._check_password(x_app_password, required=True)
    if app_module.manager.active() or (app_module.autopilot and app_module.autopilot.lock.locked()):
        raise HTTPException(409, "An analysis or the nightly cycle is running. Wipe after it finishes.")
    cache = Path(DEFAULT_CONFIG["data_cache_dir"]).resolve()
    removed = []
    pilot = app_module.autopilot
    kept = pilot.state() if pilot else {}
    try:
        _wipe(_stores(), cache, removed)
    finally:
        app_module.manager.runs.clear()
        if pilot:   # keep "already ran today", or the cycle would start again at once
            pilot._save({"last_done": kept.get("last_done"), "attempts": kept.get("attempts", {}),
                         "log": [], "last_summary": None})
    return {"wiped": removed}


def _wipe(stores, cache: Path, removed: list) -> None:
    for root in stores:
        if root.is_file():
            root.unlink()
        else:
            for child in root.iterdir():
                c = child.resolve()
                if c == cache or cache.is_relative_to(c):   # the price caches stay
                    continue
                shutil.rmtree(child) if child.is_dir() else child.unlink()
        removed.append(str(root))
