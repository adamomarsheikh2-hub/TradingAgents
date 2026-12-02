"""One analysis at a time, run on a worker thread, its progress kept as a list of events.

Each event is a small dict a browser can animate from: which agent started or
finished, which tool it called, what it said, and the final decision. A client
reads the list from any index, so a page that reconnects replays what it missed.
"""

import json
import logging
import os
import threading
import time
import traceback
import uuid
from dataclasses import dataclass, field
from pathlib import Path

from langchain_core.messages import AIMessage

from cli.prompts import detect_asset_type
from cli.stats_handler import StatsCallbackHandler
from tradingagents.agents.rating import run_rating
from tradingagents.dataflows.config import run_config
from tradingagents.default_config import DEFAULT_CONFIG
from tradingagents.graph.analyst_execution import ANALYST_NODE_SPECS
from tradingagents.graph.trading_graph import TradingAgentsGraph, _validate_trade_date
from tradingagents.supplychain import chain_for, parse_labels

logger = logging.getLogger(__name__)

ANALYST_KEYS = ("market", "social", "news", "fundamentals", "supply_chain")
SNIPPET = 600   # characters of an agent's message sent to the page


@dataclass
class Run:
    id: str
    ticker: str
    trade_date: str
    analysts: list[str]
    status: str = "queued"          # queued | running | done | error
    events: list[dict] = field(default_factory=list)
    rating: str | None = None
    report_dir: str | None = None
    error: str | None = None
    created: float = field(default_factory=time.time)
    finished: float | None = None
    stats: dict = field(default_factory=dict)   # llm_calls, tool_calls, tokens_in, tokens_out
    cond: threading.Condition = field(default_factory=threading.Condition, repr=False)

    def emit(self, type_: str, **data) -> None:
        with self.cond:
            self.events.append({"seq": len(self.events), "t": time.time(), "type": type_, **data})
            self.cond.notify_all()

    def finish(self, status: str) -> None:
        """End the run after its last event, so a reader that sees the end has every event."""
        with self.cond:
            self.status = status
            self.cond.notify_all()

    def wait_for(self, index: int, timeout: float) -> list[dict]:
        """Events from ``index`` on, waiting up to ``timeout`` for one to arrive."""
        with self.cond:
            if len(self.events) <= index and self.status not in ("done", "error"):
                self.cond.wait(timeout)
            return self.events[index:]

    def summary(self) -> dict:
        return {
            "id": self.id, "ticker": self.ticker, "trade_date": self.trade_date,
            "analysts": self.analysts, "status": self.status, "rating": self.rating,
            "error": self.error, "created": self.created, "finished": self.finished,
            "stats": self.stats, "has_report": self.report_dir is not None,
        }


def _vendor_overrides(config: dict) -> dict:
    """Data vendors from the environment, which DEFAULT_CONFIG does not read.

    TRADINGAGENTS_VENDOR_<CATEGORY>=a,b sets a category's chain (e.g. _NEWS_DATA);
    TRADINGAGENTS_TOOL_VENDOR_<TOOL>=a,b sets one tool's (e.g. _GET_NEWS).
    """
    data_vendors = dict(config.get("data_vendors") or {})
    tool_vendors = dict(config.get("tool_vendors") or {})
    for name, value in os.environ.items():
        if not value.strip():
            continue
        if name.startswith("TRADINGAGENTS_TOOL_VENDOR_"):
            tool_vendors[name.removeprefix("TRADINGAGENTS_TOOL_VENDOR_").lower()] = value.strip()
        elif name.startswith("TRADINGAGENTS_VENDOR_"):
            data_vendors[name.removeprefix("TRADINGAGENTS_VENDOR_").lower()] = value.strip()
    return {**config, "data_vendors": data_vendors, "tool_vendors": tool_vendors}


def _asset_type(ticker: str) -> str:
    return detect_asset_type(ticker).value


def _agent_of(namespace: tuple) -> str:
    """The top-level node a subgraph step belongs to: "Market Analyst:<id>" -> "Market Analyst"."""
    return namespace[0].split(":", 1)[0] if namespace else ""


def _text(message) -> str:
    content = getattr(message, "content", "")
    if isinstance(content, list):
        content = " ".join(part.get("text", "") for part in content if isinstance(part, dict))
    return (content or "").strip()


class RunManager:
    """Holds every run, finished ones kept on disk across restarts; runs one at a time."""

    def __init__(self, store_dir: str | Path | None = None, context_for=None):
        self.runs: dict[str, Run] = {}
        # Called at the start of each run for the live account the decision
        # agents are told about (an object with render(ticker)), or None.
        self.context_for = context_for
        self._lock = threading.Lock()
        self.store = Path(store_dir or Path(DEFAULT_CONFIG["results_dir"]) / "runs")
        self._load()

    def _load(self) -> None:
        """Finished runs saved by earlier processes; a run cut off by a restart has no file."""
        for path in sorted(self.store.glob("*.json")):
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
                run = Run(**{k: data[k] for k in (
                    "id", "ticker", "trade_date", "analysts", "status", "events",
                    "rating", "report_dir", "error", "created")},
                    finished=data.get("finished"), stats=data.get("stats") or {})
            except (OSError, ValueError, KeyError, TypeError) as exc:
                logger.warning("skipping unreadable run file %s: %s", path, exc)
                continue
            self.runs[run.id] = run

    def _save(self, run: Run) -> None:
        try:
            self.store.mkdir(parents=True, exist_ok=True)
            data = {**run.summary(), "events": run.events, "report_dir": run.report_dir}
            (self.store / f"{run.id}.json").write_text(json.dumps(data, default=str), encoding="utf-8")
        except OSError as exc:   # a full or read-only disk must not fail the run
            logger.warning("could not save run %s: %s", run.id, exc)

    def active(self) -> Run | None:
        return next((r for r in self.runs.values() if r.status in ("queued", "running")), None)

    def start(self, ticker: str, trade_date: str, analysts: list[str] | None) -> Run:
        ticker = ticker.strip().upper()
        if not ticker:
            raise ValueError("ticker is required")
        trade_date = _validate_trade_date(trade_date)
        asset_type = _asset_type(ticker)
        chosen = [a for a in ANALYST_KEYS if a in (analysts or ANALYST_KEYS)]
        if asset_type == "crypto":   # no company financials for a coin
            chosen = [a for a in chosen if a != "fundamentals"]
        if chain_for(ticker) is None:   # only tickers with a mapped supply chain get that analyst
            chosen = [a for a in chosen if a != "supply_chain"]
        if not chosen:
            raise ValueError("pick at least one analyst")

        with self._lock:
            if self.active() is not None:
                raise RuntimeError("an analysis is already running")
            run = Run(id=uuid.uuid4().hex[:12], ticker=ticker, trade_date=trade_date, analysts=chosen)
            self.runs[run.id] = run
        threading.Thread(target=self._execute, args=(run, asset_type), daemon=True).start()
        return run

    def _execute(self, run: Run, asset_type: str) -> None:
        run.status = "running"
        config = _vendor_overrides(DEFAULT_CONFIG.copy())
        agents = [ANALYST_NODE_SPECS[a].agent_node for a in run.analysts]
        run.emit("run_started", ticker=run.ticker, trade_date=run.trade_date,
                 asset_type=asset_type, analysts=agents,
                 models={"quick": config.get("quick_think_llm"), "deep": config.get("deep_think_llm")})
        counter = StatsCallbackHandler()
        run.counter = counter
        try:
            graph = TradingAgentsGraph(run.analysts, config=config, callbacks=[counter])
            with run_config(graph.config):
                portfolio = self._account()
                state = graph.create_run_state(run.ticker, run.trade_date, asset_type, portfolio=portfolio)
                run.emit("account_context", text=state.get("portfolio_context", "") or
                         "Not available: the broker could not be read, so the agents were told the account is unknown.")
                limits = graph.propagator.get_graph_args(callbacks=[counter])["config"]
                final_state = self._stream(run, graph, state, limits)
            graph.record_decision(run.ticker, run.trade_date, final_state)
            report_file = graph.save_reports(final_state, run.ticker)
            run.report_dir = str(report_file.parent)
            run.rating = run_rating(final_state)
            run.emit("decision", rating=run.rating,
                     text=final_state.get("final_trade_decision", ""))
            run.stats = counter.get_stats()
            run.finished = time.time()
            run.emit("run_finished", rating=run.rating, stats=run.stats)
            run.finish("done")
        except Exception as exc:   # surface every failure to the page, keep the server up
            logger.exception("run %s failed", run.id)
            run.error = f"{type(exc).__name__}: {exc}"
            run.stats = counter.get_stats()
            run.finished = time.time()
            run.emit("run_failed", error=run.error, trace=traceback.format_exc()[-2000:])
            run.finish("error")
        self._save(run)

    def _stream(self, run: Run, graph: TradingAgentsGraph, state: dict, limits: dict) -> dict:
        """Run the graph, turning LangGraph task events into agent events."""
        final_state: dict = {}
        seen_messages: set = set()
        stream = graph.graph.stream(state, stream_mode=["tasks", "values"],
                                    subgraphs=True, config=limits)
        for namespace, mode, chunk in stream:
            if mode == "values":
                if not namespace:
                    final_state = chunk
                continue
            # mode == "tasks": a node starting (no "result" yet) or finishing.
            finished = "result" in chunk
            if not namespace:
                agent = chunk["name"]
                if agent.startswith("__"):
                    continue
                if finished:
                    if chunk.get("error"):
                        run.emit("agent_error", agent=agent, error=str(chunk["error"]))
                    run.emit("agent_done", agent=agent, **self._outputs(chunk.get("result")))
                    if agent == "Supply Chain Analyst" and isinstance(chunk.get("result"), dict):
                        risk, signal = parse_labels(chunk["result"].get("supply_chain_report", ""))
                        run.emit("chain_risk", agent=agent, level=risk, signal=signal)
                    run.stats = run.counter.get_stats()
                    run.emit("stats", **run.stats)
                else:
                    run.emit("agent_working", agent=agent)
                continue

            # A step inside an analyst's own graph: its model turn or its tools.
            agent, step = _agent_of(namespace), chunk["name"]
            if not finished:
                if step == "tools":
                    run.emit("agent_tools", agent=agent)
                elif step in ("agent", "wrap_up"):
                    run.emit("agent_thinking", agent=agent)
                continue
            result = chunk.get("result") or {}
            for message in result.get("messages", []) if isinstance(result, dict) else []:
                key = getattr(message, "id", None) or id(message)
                if key in seen_messages:
                    continue
                seen_messages.add(key)
                if isinstance(message, AIMessage):
                    for call in message.tool_calls or []:
                        run.emit("tool_call", agent=agent, tool=call["name"],
                                 args={k: str(v)[:80] for k, v in (call.get("args") or {}).items()})
                    text = _text(message)
                    if text:
                        run.emit("message", agent=agent, text=text[:SNIPPET])
        return final_state

    def _account(self):
        if not self.context_for:
            return None
        try:
            return self.context_for()
        except Exception as exc:   # the analysis goes on without the account
            logger.warning("account context unavailable: %s", exc)
            return None

    @staticmethod
    def _outputs(result) -> dict:
        """What a finished top-level node wrote, trimmed for the page."""
        if not isinstance(result, dict):
            return {}
        out = {}
        for key, value in result.items():
            if key == "messages" or not value:
                continue
            if isinstance(value, dict):   # a debate state: the turn this node just took
                speaker = (value.get("latest_speaker") or "").lower()
                value = value.get(f"current_{speaker}_response") or value.get("current_response") or ""
            if isinstance(value, str) and value.strip():
                out[key] = value.strip()[:SNIPPET]
        return {"outputs": out} if out else {}
