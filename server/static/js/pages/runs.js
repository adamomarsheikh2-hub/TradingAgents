// Runs: every operation, newest first.
import { state } from "../store.js";
import { esc, num, compact, duration, dateTime } from "../format.js";
import { panel, rating, status, table } from "../ui.js";

export const title = "Runs";

export function render() {
  return panel(`${state.runs.length} operations`, table([
    { label: "Ticker", cell: (r) => `<b class="mono">${esc(r.ticker)}</b>` },
    { label: "Trade date", cell: (r) => `<span class="mono">${esc(r.trade_date)}</span>` },
    { label: "Analysts", cell: (r) => `<span class="muted">${esc((r.analysts || []).join(", "))}</span>` },
    { label: "Status", cell: (r) => status(r.status) },
    { label: "Rating", cell: (r) => rating(r.rating) },
    { label: "Run time", cls: "num", cell: (r) => (r.finished ? duration(r.finished - r.created) : "—") },
    { label: "LLM calls", cls: "num", cell: (r) => num(r.stats?.llm_calls) },
    { label: "Data pulls", cls: "num", cell: (r) => num(r.stats?.tool_calls) },
    { label: "Tokens", cls: "num", cell: (r) => (r.stats ? compact((r.stats.tokens_in || 0) + (r.stats.tokens_out || 0)) : "—") },
    { label: "Est. cost", cls: "num", cell: (r) => { const c = state.llm?.run_costs?.[r.id]; return c != null ? `$${c.toFixed(3)}` : "—"; } },
    { label: "Started", cls: "num", cell: (r) => `<span class="muted">${dateTime(r.created)}</span>` },
  ], state.runs, { href: (r) => `#/runs/${r.id}`, empty: "No runs yet. Launch one with New run." }), { flush: true });
}
