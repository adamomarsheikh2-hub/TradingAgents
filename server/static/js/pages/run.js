// One run: the decision with its levels on the chart, each agent's report,
// a timeline of who worked when, and the raw event log.
import { state, agentsOf, decisionOf, startOf, endOf } from "../store.js";
import { AGENTS, AGENT } from "../catalog.js";
import { esc, num, compact, duration, clock, levels, money, md, plain, clip } from "../format.js";
import { panel, rating, status, stats, seg, empty } from "../ui.js";
import { priceChart } from "../viz/mount.js";
import { agentTable } from "./agents.js";

export const title = "Run";

export function render(params) {
  const run = state.details[params.id];
  if (!run) return `<div class="loading">Loading run…</div>`;
  const d = decisionOf(run);
  const lv = d ? levels(d.text) : {};
  const s = run.stats || {};
  const T = String(run.ticker).toUpperCase();
  const cost = state.llm?.run_costs?.[run.id];

  const head = `<div class="page-head">
    <div>
      <div class="crumbs"><a href="#/runs">Runs</a> / <span class="mono">${esc(run.id)}</span>${run.sample ? " · sample" : ""}</div>
      <div class="quote"><h1><a href="#/t/${esc(T)}" style="color:inherit">${esc(T)}</a></h1><span class="muted">${esc(run.trade_date)}</span>${status(run.status)}</div>
    </div>
    <div class="right"><a class="btn sm" href="#/workflow/${esc(run.id)}">Workflow</a>${run.sample ? "" : `<a class="btn sm" target="_blank" rel="noopener" href="/api/runs/${esc(run.id)}/report">Full report</a>`}</div>
  </div>`;

  const strip = stats([
    { k: "Rating", v: rating(run.rating || d?.rating) },
    { k: "Entry", v: money(lv.entry) },
    { k: "Stop", v: money(lv.stop), tone: lv.stop ? "neg" : "" },
    { k: "Target", v: money(lv.tp), tone: lv.tp ? "pos" : "" },
    { k: "Reward : risk", v: lv.rr ? lv.rr.toFixed(2) : "—" },
    { k: "Run time", v: duration(endOf(run) - startOf(run)), s: `${num(s.llm_calls)} LLM calls · ${num(s.tool_calls)} pulls` },
    { k: "Tokens", v: compact((s.tokens_in || 0) + (s.tokens_out || 0)), s: cost != null ? `About $${cost.toFixed(3)}` : "" },
  ]);

  const chart = d ? panel("Price and levels", priceChart({ key: `run:${run.id}`, ticker: T, range: state.chartRange, mode: state.chartMode, levels: lv, date: run.trade_date, rating: d.rating }),
    { aside: `${seg("range", [["1M", "1M"], ["3M", "3M"], ["6M", "6M"], ["1Y", "1Y"]], state.chartRange)} ${seg("mode", [["candle", "Candles"], ["line", "Line"]], state.chartMode)}` }) : "";

  const decision = d
    ? panel("Final decision", `<div class="prose">${md(d.text)}</div>`, { aside: "Portfolio Manager" })
    : panel("Final decision", empty(run.status === "running" ? "In progress." : "No decision recorded."));

  return `${head}${run.error ? `<div class="alert">${esc(run.error)}</div>` : ""}${strip}
    ${chart}
    <div class="grid cols-main mt">
      <div class="stack">${decision}${panel("Agent reports", reports(run), { flush: true })}</div>
      <div class="stack">${panel("Agents", agentTable(run, { compact: true }), { flush: true, aside: "Click for details" })}</div>
    </div>
    <div class="mt">${panel("Timeline", timeline(run))}</div>
    <div class="mt">${panel("Event log", eventLog(run), { flush: true })}</div>`;
}

// Who worked when: one bar per agent from start to finish.
function timeline(run) {
  const agents = Object.values(agentsOf(run)).filter((a) => a.started);
  if (!agents.length) return empty("Nothing has started yet.");
  const t0 = startOf(run);
  const t1 = Math.max(endOf(run) || 0, ...agents.map((a) => a.ended || Date.now() / 1000));
  const span = Math.max(1, t1 - t0);
  const axis = Array.from({ length: 7 }, (_, i) => `<span style="left:${(i / 6) * 100}%">${duration((span * i) / 6)}</span>`).join("");
  const rows = AGENTS.map((m) => agents.find((a) => a.name === m.name)).filter(Boolean).map((a) => {
    const left = ((a.started - t0) / span) * 100;
    const width = Math.max(0.5, (((a.ended || t1) - a.started) / span) * 100);
    return `<div class="gantt-row"><span>${esc(a.name)}</span>
      <span class="gantt-track"><span class="gantt-bar ${a.status}" style="left:${left}%;width:${width}%"></span></span>
      <span class="r muted">${duration((a.ended || t1) - a.started)}</span></div>`;
  }).join("");
  return `<div class="gantt">${rows}</div><div class="gantt-axis">${axis}</div>`;
}

function reports(run) {
  const agents = agentsOf(run);
  const items = AGENTS.map((m) => agents[m.name]).filter((a) => Object.values(a.outputs).some((v) => typeof v === "string" && v.trim()));
  if (!items.length) return empty("Reports appear as agents finish.");
  return items.map((a) => {
    const text = Object.entries(a.outputs).filter(([, v]) => typeof v === "string").map(([k, v]) => `**${k.replace(/_/g, " ")}**\n${v}`).join("\n\n");
    return `<details class="rep"><summary><b>${esc(a.name)}</b><span class="muted">${esc(clip(plain(text), 110))}</span></summary>
      <div class="prose">${md(text)}</div></details>`;
  }).join("");
}

function eventLog(run) {
  const rows = (run.events || []).filter((e) => e.type !== "stats" && e.type !== "agent_thinking").slice(-300).reverse();
  if (!rows.length) return empty("No events.");
  const what = (e) => {
    switch (e.type) {
      case "tool_call": return `${esc(e.tool)} <span class="muted">${esc(Object.entries(e.args || {}).map(([k, v]) => `${k}=${v}`).join(" "))}</span>`;
      case "message": return esc(clip(plain(e.text), 220));
      case "agent_done": return `finished <span class="muted">${esc(clip(plain(Object.values(e.outputs || {})[0] || ""), 160))}</span>`;
      case "agent_working": return "started";
      case "agent_tools": return `<span class="muted">using tools</span>`;
      case "decision": return `<b>Decision: ${esc(e.rating)}</b>`;
      case "agent_error": case "run_failed": return `<span class="neg">${esc(e.error)}</span>`;
      case "run_started": return `Run started · ${esc(e.models?.quick || "")} / ${esc(e.models?.deep || "")}`;
      case "run_finished": return `Run finished · ${esc(e.rating || "")}`;
      default: return esc(e.type);
    }
  };
  return `<div class="log scroll">${rows.map((e) => `<div class="row"><span class="muted">${clock(e.t)}</span>
    <span class="who">${esc(AGENT[e.agent]?.name || "System")}</span><span class="what">${what(e)}</span></div>`).join("")}</div>`;
}
