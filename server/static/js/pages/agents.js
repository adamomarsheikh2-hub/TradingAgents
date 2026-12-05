// Agents: who is doing what in a run, stage by stage, plus the latest activity.
// Click an agent for its role, findings and tool calls.
import { state, focusRun, agentsOf, startOf, endOf } from "../store.js";
import { TEAMS, AGENTS, AGENT } from "../catalog.js";
import { esc, num, compact, duration, clock, plain, clip } from "../format.js";
import { panel, pageHead, stats, status, table, empty } from "../ui.js";

export const title = "Agents";

export function render() {
  const run = focusRun();
  if (!run) return pageHead("Agents") + empty("No run to show. Start one from the System page.");
  const s = run.stats || {};
  const list = Object.values(agentsOf(run));
  const elapsed = (run.status === "running" ? Date.now() / 1000 : endOf(run)) - startOf(run);
  const options = [...(state.sample ? [{ id: run.id, ticker: run.ticker, trade_date: run.trade_date, sample: true }] : []), ...state.runs]
    .map((r) => `<option value="${esc(r.id)}" ${r.id === run.id ? "selected" : ""}>${esc(r.ticker)} · ${esc(r.trade_date)}${r.sample ? " (sample)" : ""}${r.status === "running" ? " · running" : ""}</option>`).join("");

  return `${pageHead("Agents", "Thirteen agents in five stages. Analysts gather evidence, researchers debate it, the trader proposes, risk challenges, the portfolio manager decides.",
      `<select class="select" data-action="focus-run" aria-label="Run">${options}</select>`)}
    ${stats([
      { k: "Run", v: `${esc(run.ticker)} <span class="muted small">${esc(run.trade_date)}</span>`, s: status(run.status) },
      { k: "Elapsed", v: duration(elapsed) },
      { k: "Agents done", v: `${list.filter((a) => a.status === "done").length} / ${list.filter((a) => a.status !== "off").length}` },
      { k: "Data pulls", v: num(s.tool_calls ?? list.reduce((n, a) => n + a.tools.length, 0)) },
      { k: "LLM calls", v: num(s.llm_calls) },
      { k: "Tokens", v: compact((s.tokens_in || 0) + (s.tokens_out || 0)) },
    ])}
    <div class="grid cols-main">
      ${panel("Pipeline", agentTable(run), { flush: true, aside: "Click an agent for details" })}
      ${panel("Latest activity", activity(run), { flush: true })}
    </div>`;
}

export function agentTable(run, { compact = false } = {}) {
  const agents = agentsOf(run);
  const rows = TEAMS.flatMap((team) => [{ group: team.name }, ...AGENTS.filter((a) => a.team === team.key).map((a) => agents[a.name])]);
  return table([
    { label: "Agent", cell: (a) => `<span class="sym">${esc(a.name)}</span>` },
    { label: "Status", cell: (a) => status(a.status) },
    { label: "Time", cls: "r", cell: (a) => (a.started ? duration((a.ended || Date.now() / 1000) - a.started) : "—") },
    { label: "Pulls", cls: "r", cell: (a) => (a.tools.length ? String(a.tools.length) : "—") },
    ...(compact ? [] : [{ label: "Now", cls: "wrap", cell: (a) => `<span class="muted">${esc(now(a))}</span>` }]),
  ], rows, { attrs: (a) => `class="link" data-action="inspect" data-agent="${esc(a.name)}"` });
}

function now(a) {
  if (a.status === "working") return clip(plain(a.lastText) || "Working", 90);
  if (a.status === "done") {
    const out = Object.values(a.outputs).find((v) => typeof v === "string" && v.trim());
    return out ? clip(plain(out), 90) : "Finished";
  }
  return a.status === "error" ? "Failed" : a.status === "off" ? "Not part of this run" : "Waiting for its turn";
}

function activity(run) {
  const evs = (run.events || []).filter((e) => ["tool_call", "agent_done", "agent_working", "decision", "run_failed", "agent_error"].includes(e.type)).slice(-24).reverse();
  if (!evs.length) return empty("No activity yet.");
  return `<ul class="feed">${evs.map((e) => {
    const who = AGENT[e.agent]?.name || "System";
    const what = e.type === "tool_call" ? `called ${esc(e.tool)}` : e.type === "agent_done" ? "finished"
      : e.type === "agent_working" ? "started" : e.type === "decision" ? `decided <b>${esc(e.rating)}</b>` : `<span class="neg">${esc(clip(plain(e.error || "failed"), 80))}</span>`;
    return `<li><time>${clock(e.t)}</time><span><b>${esc(who)}</b> ${what}</span></li>`;
  }).join("")}</ul>`;
}
