// Runs: every analysis, newest first.
import { state } from "../store.js";
import { esc, num, compact, duration, dateTime } from "../format.js";
import { panel, pageHead, rating, status, table } from "../ui.js";

export const title = "Runs";

export function render() {
  const cost = Object.values(state.llm?.run_costs || {}).reduce((a, b) => a + b, 0);
  return `${pageHead("Runs", `${state.runs.length} analyses${cost ? ` · about $${cost.toFixed(2)} in model spend` : ""}`)}
    ${panel("", table([
      { label: "Symbol", cell: (r) => `<span class="sym">${esc(r.ticker)}</span>` },
      { label: "Trade date", cell: (r) => esc(r.trade_date) },
      { label: "Status", cell: (r) => status(r.status) },
      { label: "Rating", cell: (r) => rating(r.rating) },
      { label: "Run time", cls: "r", cell: (r) => (r.finished ? duration(r.finished - r.created) : "—") },
      { label: "LLM calls", cls: "r", cell: (r) => num(r.stats?.llm_calls) },
      { label: "Data pulls", cls: "r", cell: (r) => num(r.stats?.tool_calls) },
      { label: "Tokens", cls: "r", cell: (r) => (r.stats ? compact((r.stats.tokens_in || 0) + (r.stats.tokens_out || 0)) : "—") },
      { label: "Cost", cls: "r", cell: (r) => { const c = state.llm?.run_costs?.[r.id]; return c != null ? `$${c.toFixed(3)}` : "—"; } },
      { label: "Started", cls: "r", cell: (r) => `<span class="muted">${dateTime(r.created)}</span>` },
    ], state.runs, { href: (r) => `#/runs/${r.id}`, empty: "No runs yet. Start one from the System page." }), { flush: true })}`;
}
