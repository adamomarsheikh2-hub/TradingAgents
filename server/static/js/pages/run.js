// One run: decision and levels, the execution timeline, each agent's report,
// and the raw event log.
import { state, agentsOf, decisionOf, startOf, endOf } from "../store.js";
import { AGENTS, AGENT } from "../catalog.js";
import { esc, num, compact, duration, clock, levels, money, md, plain, clip } from "../format.js";
import { panel, kpi, rating, status, empty, kv } from "../ui.js";
import { chart } from "./overview.js";

export const title = "Run";

export function render(params) {
  const run = state.details[params.id];
  if (!run) return `<div class="loading">Loading run…</div>`;
  const d = decisionOf(run);
  const lv = d ? levels(d.text) : {};
  const s = run.stats || {};
  const t0 = startOf(run), t1 = endOf(run);

  const head = `<div class="run-head">
    <div>
      <div class="crumbs"><a href="#/runs">Runs</a> / <span class="mono">${esc(run.id)}</span>${run.sample ? ` <span class="tag">sample</span>` : ""}</div>
      <div class="run-title"><span class="big-ticker">${esc(run.ticker)}</span><span class="muted mono">${esc(run.trade_date)}</span>${status(run.status)}</div>
    </div>
    <div class="run-rating">${rating(run.rating || d?.rating, "xl")}</div>
  </div>`;

  const kpis = `<div class="kpis">
    ${kpi("Entry", `<span class="c-entry">${money(lv.entry)}</span>`)}
    ${kpi("Stop", `<span class="c-stop">${money(lv.stop)}</span>`)}
    ${kpi("Take profit", `<span class="c-tp">${money(lv.tp)}</span>`)}
    ${kpi("Reward : risk", lv.rr ? lv.rr.toFixed(2) : "—")}
    ${kpi("Run time", duration(t1 - t0))}
    ${kpi("Tokens", compact((s.tokens_in || 0) + (s.tokens_out || 0)), `${num(s.llm_calls)} LLM · ${num(s.tool_calls)} data pulls`)}
  </div>`;

  const error = run.error ? `<div class="alert">${esc(run.error)}</div>` : "";
  const decision = d
    ? panel("Final decision", `<div class="prose">${md(d.text)}</div>`, {
      aside: run.sample ? "" : `<a class="link-more" target="_blank" rel="noopener" href="/api/runs/${esc(run.id)}/report">Full report ↗</a>` })
    : panel("Final decision", empty(run.status === "running" ? "In progress." : "No decision recorded."));

  return `${head}${error}${kpis}
    ${d ? panel("price · levels · volatility cone", chart(run, d, lv)) : ""}
    ${panel("Execution timeline", timeline(run))}
    <div class="cols-2-1">
      ${decision}
      ${panel("Agent reports", reports(run), { flush: true })}
    </div>
    ${panel("Event log", eventLog(run), { flush: true })}`;
}

// A Gantt chart: one bar per agent from start to finish.
function timeline(run) {
  const agents = Object.values(agentsOf(run)).filter((a) => a.started);
  if (!agents.length) return empty("Nothing has started yet.");
  const t0 = startOf(run);
  const t1 = Math.max(endOf(run) || 0, ...agents.map((a) => a.ended || Date.now() / 1000));
  const span = Math.max(1, t1 - t0);
  const ticks = 6;
  const axis = Array.from({ length: ticks + 1 }, (_, i) => `<span style="left:${(i / ticks) * 100}%">${duration((span * i) / ticks)}</span>`).join("");
  const rows = AGENTS.filter((a) => agents.some((x) => x.name === a.name)).map((meta) => {
    const a = agents.find((x) => x.name === meta.name);
    const left = ((a.started - t0) / span) * 100;
    const width = Math.max(0.6, (((a.ended || t1) - a.started) / span) * 100);
    const marks = a.tools.map((t) => `<i style="left:${((t.t - a.started) / Math.max(1, (a.ended || t1) - a.started)) * 100}%"></i>`).join("");
    return `<div class="gantt-row">
      <span class="gantt-label"><span class="code" style="--c:${meta.color}">${esc(meta.code)}</span>${esc(meta.name)}</span>
      <span class="gantt-track"><span class="gantt-bar g-${a.status}" style="left:${left}%;width:${width}%;--c:${meta.color}">${marks}</span></span>
      <span class="gantt-time mono">${duration((a.ended || t1) - a.started)}</span>
    </div>`;
  }).join("");
  return `<div class="gantt">${rows}<div class="gantt-axis">${axis}</div></div>
    <div class="muted small">Ticks on a bar are data pulls. Bars in an agent's colour; the analysts run side by side.</div>`;
}

function reports(run) {
  const agents = agentsOf(run);
  const items = AGENTS.map((m) => agents[m.name]).filter((a) => Object.values(a.outputs).some((v) => typeof v === "string" && v.trim()));
  if (!items.length) return empty("Reports appear as agents finish.");
  return items.map((a) => {
    const text = Object.entries(a.outputs).filter(([, v]) => typeof v === "string").map(([k, v]) => `**${k.replace(/_/g, " ")}**\n${v}`).join("\n\n");
    return `<details class="report" style="--c:${a.color}">
      <summary><span class="code">${esc(a.code)}</span>${esc(a.name)}<span class="muted small">${esc(clip(plain(text), 70))}</span></summary>
      <div class="prose">${md(text)}</div>
    </details>`;
  }).join("") + `<div class="muted small pad">Excerpts as streamed; the full report has everything.</div>`;
}

function eventLog(run) {
  const rows = (run.events || []).filter((e) => e.type !== "stats" && e.type !== "agent_thinking").slice(-300).reverse();
  if (!rows.length) return empty("No events.");
  const what = (e) => {
    switch (e.type) {
      case "tool_call": return `→ ${esc(e.tool)} <span class="muted">${esc(Object.entries(e.args || {}).map(([k, v]) => `${k}=${v}`).join(" "))}</span>`;
      case "message": return esc(clip(plain(e.text), 220));
      case "agent_done": return `<span class="c-pos">reported</span> <span class="muted">${esc(clip(plain(Object.values(e.outputs || {})[0] || ""), 160))}</span>`;
      case "agent_working": return "on station";
      case "agent_tools": return `<span class="muted">using tools</span>`;
      case "decision": return `<b>Decision: ${esc(e.rating)}</b>`;
      case "agent_error": case "run_failed": return `<span class="c-neg">${esc(e.error)}</span>`;
      case "run_started": return `Operation ${esc(e.ticker)} started · ${esc(e.models?.quick || "")} / ${esc(e.models?.deep || "")}`;
      case "run_finished": return `Operation complete · ${esc(e.rating || "")}`;
      default: return esc(e.type);
    }
  };
  return `<div class="log">${rows.map((e) => {
    const meta = AGENT[e.agent];
    return `<div class="log-row t-${esc(e.type)}">
      <span class="log-t mono">${clock(e.t)}</span>
      <span class="log-who">${meta ? `<span class="code" style="--c:${meta.color}">${esc(meta.code)}</span>` : `<span class="code sys">SYS</span>`}</span>
      <span class="log-what">${what(e)}</span>
    </div>`;
  }).join("")}</div>`;
}
