// Agent room: the work floor. Every agent has a desk in its team's zone; the
// desk shows what it is doing now and what is on its screen. Click to inspect.
import { state, focusRun, agentsOf, startOf, endOf } from "../store.js";
import { TEAMS, AGENTS } from "../catalog.js";
import { esc, num, compact, duration, clock, plain, clip } from "../format.js";
import { status, empty } from "../ui.js";

export const title = "Agent room";

export function render() {
  const run = focusRun();
  if (!run) return empty("No run to show. Launch one with New run.");
  const agents = agentsOf(run);
  const list = Object.values(agents);
  const s = run.stats || {};
  const handoffs = list.filter((a) => a.status === "done").length;
  const tools = list.reduce((n, a) => n + a.tools.length, 0);
  const elapsed = (run.status === "running" ? Date.now() / 1000 : endOf(run)) - startOf(run);

  const options = [...(state.sample ? [{ id: run.id, ticker: run.ticker, trade_date: run.trade_date, sample: true }] : []), ...state.runs]
    .map((r) => `<option value="${esc(r.id)}" ${r.id === run.id ? "selected" : ""}>${esc(r.ticker)} · ${esc(r.trade_date)}${r.sample ? " (sample)" : ""}${r.status === "running" ? " · LIVE" : ""}</option>`).join("");

  const strip = `<div class="floor-stats">
    <div><span>Run</span><select data-action="focus-run" class="select">${options}</select></div>
    <div><span>Status</span>${status(run.status)}</div>
    <div><span>Elapsed</span><b class="mono">${duration(elapsed)}</b></div>
    <div><span>Hand-offs</span><b class="mono">${handoffs}</b></div>
    <div><span>Data pulls</span><b class="mono">${num(tools)}</b></div>
    <div><span>LLM calls</span><b class="mono">${num(s.llm_calls)}</b></div>
    <div><span>Tokens</span><b class="mono">${compact((s.tokens_in || 0) + (s.tokens_out || 0))}</b></div>
  </div>`;

  const zones = TEAMS.map((team) => {
    const desks = AGENTS.filter((a) => a.team === team.key).map((a) => desk(agents[a.name])).join("");
    return `<section class="zone zone-${team.key}">
      <header class="zone-head"><h3>${esc(team.name)}</h3><span>${esc(team.blurb)}</span></header>
      <div class="desks">${desks}</div>
    </section>`;
  }).join("");

  const legend = `<div class="floor-legend">
    <span><i class="lg working"></i>desk lit in its colour: working</span>
    <span><i class="lg done"></i>green tick: reported</span>
    <span><i class="lg idle"></i>dim: waiting for its turn</span>
    <span><i class="lg error"></i>red: stuck or failed</span>
    <span class="muted">Click a desk to see what the agent is doing and why.</span>
  </div>`;

  return `${strip}<div class="floor">${zones}</div>${legend}`;
}

function desk(a) {
  const screen = screenLines(a);
  const time = a.started ? duration((a.ended || Date.now() / 1000) - a.started) : "—";
  const now = a.status === "working"
    ? clip(plain(a.lastText) || "On station", 90)
    : a.status === "done" ? "Report filed" : a.status === "error" ? "Stuck" : a.status === "off" ? "Not on this run" : "Waiting for its turn";
  return `<button class="desk d-${a.status} ${state.selectedAgent === a.name ? "selected" : ""}" style="--c:${a.color}" data-action="inspect" data-agent="${esc(a.name)}">
    <div class="desk-top">
      <span class="code">${esc(a.code)}</span>
      <span class="desk-name">${esc(a.name)}</span>
      <span class="dot s-${a.status}" title="${esc(a.status)}"></span>
    </div>
    <div class="desk-now">${esc(now)}</div>
    <div class="screen">${screen}</div>
    <div class="desk-foot"><span>${a.tools.length} pulls</span><span>${time}</span></div>
  </button>`;
}

// The desk's monitor: latest tool calls, else the start of its report.
function screenLines(a) {
  if (a.tools.length) {
    return a.tools.slice(-3).map((t) => `<div class="scr-line"><span class="scr-t">${clock(t.t)}</span>${esc(t.tool)}</div>`).join("");
  }
  const out = Object.values(a.outputs).find((v) => typeof v === "string" && v.trim());
  if (out) return `<div class="scr-text">${esc(clip(plain(out), 150))}</div>`;
  if (a.messages.length) return `<div class="scr-text">${esc(clip(plain(a.messages[a.messages.length - 1].text), 150))}</div>`;
  if (a.status === "done") return `<div class="scr-idle done">✓ complete</div>`;
  return `<div class="scr-idle">— no signal —</div>`;
}

export function onAction(action, el) {
  if (action === "inspect") return { inspect: el.dataset.agent };
  return null;
}
