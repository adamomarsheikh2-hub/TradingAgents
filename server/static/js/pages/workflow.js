// Workflow: exactly what happens, in order. The nightly cycle (sync, queue,
// supply-chain scan, analyses, orders) and, for one run, every agent step from
// the first analyst to the order, with times, tool calls and what each wrote.
import { state, focusRun, decisionOf, startOf, endOf } from "../store.js";
import { AGENT } from "../catalog.js";
import { desk, planFor } from "../desk.js";
import { esc, nyClock as clock, duration, md, plain, clip, isoTime } from "../format.js";
import { panel, pageHead, status, rating, empty } from "../ui.js";
import { KIND, checks } from "./trading.js";
import { riskBadge } from "../components/chain.js";

export const title = "Workflow";

const STAGES = [
  { key: "analysts", title: "Analysts", sub: "Run at the same time. Each gathers its own evidence and files one report.",
    agents: ["Market Analyst", "Sentiment Analyst", "News Analyst", "Fundamentals Analyst", "Supply Chain Analyst", "Memory Log"] },
  { key: "research", title: "Research debate", sub: "Bull and Bear argue over every report, turn by turn; the Research Manager rules and writes the plan.",
    agents: ["Bull Researcher", "Bear Researcher", "Research Manager"] },
  { key: "trader", title: "Trader", sub: "Turns the plan into a proposal: action, entry, stop, target.", agents: ["Trader"] },
  { key: "risk", title: "Risk debate", sub: "Aggressive, Conservative and Neutral challenge the proposal in turn.",
    agents: ["Aggressive Analyst", "Conservative Analyst", "Neutral Analyst"] },
  { key: "pm", title: "Portfolio Manager", sub: "Weighs everything, including past lessons and the chain risk, and issues the final rating.", agents: ["Portfolio Manager"] },
];
const STAGE_OF = Object.fromEntries(STAGES.flatMap((s) => s.agents.map((a) => [a, s.key])));
const ICON = { done: "✓", working: "›", pending: "–", error: "✕", skipped: "–" };

export function render(params) {
  const run = params.id ? state.details[params.id] : focusRun();
  const options = state.runs.map((r) => `<option value="${esc(r.id)}" ${run && r.id === run.id ? "selected" : ""}>${esc(r.ticker)} · ${esc(r.trade_date)}${r.status === "running" ? " · running" : ""}</option>`).join("");
  return `${pageHead("Workflow", "Exactly what happens, in order: the nightly cycle, then every step inside one analysis run. Times are New York.",
      state.runs.length ? `<select class="select" data-action="workflow-run" aria-label="Run">${options}</select>` : "")}
    ${panel("Nightly cycle", cycle(), { flush: true, aside: cycleAside() })}
    <div class="mt">${run ? panel(`Analysis run · ${run.ticker} ${run.trade_date}`, runSteps(run), { flush: true, aside: runAside(run) }) : empty("No runs yet.")}</div>`;
}

// ------------------------------------------------------------- the cycle
function cycleAside() {
  const a = desk.auto;
  if (!a) return "";
  return a.enabled ? `${a.phase === "idle" ? "Idle" : `Now: ${esc(a.phase)}`} · next ${esc(isoTime(a.next_run))} NY` : "Autopilot off";
}

function cycle() {
  const a = desk.auto;
  if (!a) return empty(desk.errors.auto || "Loading…");
  const log = a.log || [];
  const startIdx = log.findLastIndex((l) => /cycle started/.test(l.msg));
  if (startIdx < 0) return empty("No cycle has run yet.");
  const entries = log.slice(startIdx);
  const find = (re) => entries.find((l) => re.test(l.msg));
  const finished = find(/cycle done|cycle failed/);
  const phase = a.phase || "idle";
  const live = !finished && phase !== "idle";

  const queue = find(/^analysis queue:/);
  const scanned = find(/^supply chains scanned|^supply-chain scan failed/);
  const started = entries.filter((l) => /: analysis started/.test(l.msg));
  const orders = entries.filter((l) => /^(ENTER|EXIT|TRIM|MOVE_STOP|CANCEL) /.test(l.msg));
  const st = (done, running) => (done ? "done" : running ? "working" : live ? "pending" : "skipped");

  const analyses = started.map((l) => {
    const t = l.msg.split(":")[0];
    const id = (l.msg.match(/\(([\w-]+)\)/) || [])[1];
    const end = entries.find((e) => e.msg.startsWith(`${t}: `) && !/analysis started/.test(e.msg) && e.at >= l.at);
    const ok = end && !/error|gave up|still running|cannot/.test(end.msg);
    return { t, id, start: l.at, end: end?.at, status: end ? (ok ? "done" : "error") : "working", result: end?.msg.split(": ").slice(1).join(": ") };
  });

  const steps = [
    { n: 1, name: "Sync the broker", desc: "Fills, closed trades in R, and unfilled entries older than their trading-day limit are cancelled.",
      status: st(!!queue, phase === "syncing"), at: entries[0].at, detail: esc(entries[0].msg) },
    { n: 2, name: "Build the analysis queue", desc: "Every watchlist name without a fresh call, plus open positions due a re-analysis, up to the daily budget.",
      status: st(!!queue, phase === "planning"), at: queue?.at, detail: esc(queue?.msg || "") },
    { n: 3, name: "Scan the supply chains", desc: "Code only: chain members' prices against the sector, disruption headlines, geopolitics. Alarmed tickers move to the front.",
      status: st(!!scanned, phase.startsWith("scanning")), at: scanned?.at, detail: esc(scanned?.msg || "") },
    { n: 4, name: `Analyse ${analyses.length || (queue ? queue.msg.split(":")[1].split(",").filter((x) => x.trim() && x.trim() !== "empty").length : 0)} tickers`,
      desc: "One full agent run per ticker, one after another (the run below shows the steps inside one).",
      status: st(phase === "executing" || !!finished, phase.startsWith("analysing")), at: analyses[0]?.start,
      detail: analyses.length ? `<ul class="wf-sub">${analyses.map((x) => `<li><span class="wf-icon s-${x.status}">${ICON[x.status]}</span>
          <b>${x.id ? `<a href="#/workflow/${esc(x.id)}">${esc(x.t)}</a>` : esc(x.t)}</b> <span class="muted">${esc(isoTime(x.start).slice(6))}${x.end ? `–${esc(isoTime(x.end).slice(6))}` : ""}</span> ${esc(x.result || "running")}</li>`).join("")}</ul>` : "" },
    { n: 5, name: "Rebuild the plan and send orders", desc: "Fresh decisions go through the rules (including the supply-chain gate); exits first, then stop moves, then entries.",
      status: st(!!finished, phase === "executing"), at: orders[0]?.at,
      detail: orders.length ? `<ul class="wf-sub">${orders.map((o) => `<li>${esc(o.msg)}${o.detail ? ` <span class="muted">${esc(o.detail)}</span>` : ""}</li>`).join("")}</ul>` : (finished ? "No orders." : "") },
    { n: 6, name: "Cycle done", desc: "Analyses are marked so open positions know when they were last re-analysed.",
      status: finished ? (/failed/.test(finished.msg) ? "error" : "done") : live ? "pending" : "skipped", at: finished?.at, detail: esc(finished?.msg || "") },
  ];
  return `<ol class="wf">${steps.map((s) => step({ ...s, time: s.at ? isoTime(s.at).slice(6) : "" })).join("")}</ol>`;
}

// --------------------------------------------------------------- one run
function runAside(run) {
  const d = decisionOf(run);
  return `${status(run.status)} · ${duration((run.status === "running" ? Date.now() / 1000 : endOf(run)) - startOf(run))}${d ? ` · ${rating(d.rating)}` : ""}
    · <a href="#/runs/${esc(run.id)}">Reports</a>`;
}

// Each agent turn as a step, from the run's events, in the order it happened.
function stepsOf(run) {
  const steps = [];
  const open = {};
  const turns = {};
  for (const e of run.events || []) {
    const a = e.agent;
    if (e.type === "agent_working") {
      turns[a] = (turns[a] || 0) + 1;
      const s = { agent: a, turn: turns[a], start: e.t, end: null, status: "working", tools: [], msgs: [], outputs: {} };
      steps.push(s); open[a] = s;
    } else if (e.type === "agent_done") {
      let s = open[a];
      if (!s) { s = { agent: a, turn: 1, start: e.t, end: null, status: "working", tools: [], msgs: [], outputs: {} }; steps.push(s); }
      Object.assign(s, { end: e.t, status: s.status === "error" ? "error" : "done", outputs: e.outputs || {} });
      delete open[a];
    } else if (e.type === "tool_call" && (open[a] || steps.findLast((s) => s.agent === a))) {
      (open[a] || steps.findLast((s) => s.agent === a)).tools.push(e);
    } else if (e.type === "message" && open[a]) {
      open[a].msgs.push(e);
    } else if (e.type === "agent_error" && open[a]) {
      open[a].status = "error"; open[a].error = e.error;
    } else if (e.type === "chain_risk") {
      const s = steps.findLast((x) => x.agent === "Supply Chain Analyst");
      if (s) s.chain = e;
    }
  }
  if (run.status === "error") for (const s of steps) if (s.status === "working") s.status = "error";
  return steps;
}

function runSteps(run) {
  const steps = stepsOf(run);
  const t0 = startOf(run);
  const live = run.status === "running" || run.status === "queued";
  const multi = Object.fromEntries(Object.entries(steps.reduce((m, s) => ({ ...m, [s.agent]: (m[s.agent] || 0) + 1 }), {})));
  const started = (run.events || []).find((e) => e.type === "run_started");
  const onDuty = new Set(started?.analysts || []);
  let n = 0;

  const stages = STAGES.map((stage, i) => {
    const own = steps.filter((s) => STAGE_OF[s.agent] === stage.key);
    const pending = live ? stage.agents.filter((a) => !own.some((s) => s.agent === a) && (stage.key !== "analysts" || onDuty.has(a) || a === "Memory Log")) : [];
    const start = own.length ? Math.min(...own.map((s) => s.start)) : null;
    const end = own.length && own.every((s) => s.end) ? Math.max(...own.map((s) => s.end)) : null;
    const stStatus = own.some((s) => s.status === "error") ? "error" : own.some((s) => s.status === "working") ? "working"
      : own.length && !pending.length ? "done" : live ? "pending" : own.length ? "done" : "skipped";
    const rows = own.sort((x, y) => x.start - y.start).map((s) => {
      n += 1;
      const meta = AGENT[s.agent] || {};
      const label = multi[s.agent] > 1 ? `${s.agent} · turn ${s.turn}` : s.agent;
      return step({
        n, name: label, status: s.status, time: clock(s.start).slice(0, 8),
        dur: s.end ? duration(s.end - s.start) : live ? duration(Date.now() / 1000 - s.start) : "",
        offset: `+${duration(s.start - t0)}`,
        desc: esc(clip(meta.role || "", 140)) + (s.tools.length ? ` · ${s.tools.length} tool call${s.tools.length > 1 ? "s" : ""}` : ""),
        extra: s.chain?.level ? riskBadge(s.chain.level) : "",
        detail: detail(s, meta),
      });
    }).join("") + pending.map((a) => step({ n: "", name: a, status: "pending", desc: "Waiting for its turn." })).join("");
    return `<li class="wf-stage s-${stStatus}">
      <div class="wf-stage-head"><span class="wf-icon s-${stStatus}">${ICON[stStatus]}</span>
        <b>${i + 1} · ${esc(stage.title)}</b><span class="note">${esc(stage.sub)}</span>
        <span class="wf-dur">${start ? (end ? duration(end - start) : live ? "running" : "") : ""}</span></div>
      ${rows ? `<ol class="wf">${rows}</ol>` : ""}
    </li>`;
  }).join("");

  return `<ol class="wf-stages">${accountStep(run)}${stages}${afterRun(run)}</ol>`;
}

// What the decision agents were told about the account before they started.
function accountStep(run) {
  const e = (run.events || []).find((x) => x.type === "account_context");
  const body = e ? `<div class="wf-detail"><pre class="ctx">${esc(e.text)}</pre></div>` : "";
  return `<li class="wf-stage"><div class="wf-stage-head"><span class="wf-icon s-${e ? "done" : "skipped"}">${ICON[e ? "done" : "skipped"]}</span>
      <b>0 · Account snapshot</b><span class="note">Read from the broker before the agents start: what is held, working orders, and exactly how each rating will be executed for this account.</span></div>
    <ol class="wf">${step({ n: "", name: "Told to the Trader, risk analysts and Portfolio Manager", status: e ? "done" : "skipped",
      desc: e ? esc(clip(e.text.split("\n").filter((l) => l.startsWith("- ")).slice(0, 2).join(" · ").replace(/- /g, ""), 160)) : "Runs before this change were not told the account.",
      time: e ? clock(e.t).slice(0, 8) : "", detail: body })}</ol></li>`;
}

function detail(s, meta) {
  const out = Object.entries(s.outputs).filter(([, v]) => typeof v === "string" && v.trim())
    .map(([k, v]) => `**${k.replace(/_/g, " ")}** (excerpt)\n${v}`).join("\n\n");
  const tools = s.tools.map((t) => `<div><span class="muted">${clock(t.t)}</span><b>${esc(t.tool)}</b>
    <span class="args">${esc(Object.entries(t.args || {}).map(([k, v]) => `${k}=${v}`).join("  "))}</span></div>`).join("");
  const last = s.msgs.length ? s.msgs[s.msgs.length - 1] : null;
  return `<div class="wf-detail">
    ${meta.next ? `<p class="note">Next: ${esc(meta.next)}</p>` : ""}
    ${s.error ? `<div class="alert">${esc(s.error)}</div>` : ""}
    ${tools ? `<h5>Tool calls</h5><div class="calls">${tools}</div>` : ""}
    ${out ? `<h5>What it wrote</h5><div class="prose">${md(out)}</div>` : last ? `<h5>Latest</h5><p class="note">${esc(clip(plain(last.text), 500))}</p>` : ""}
  </div>`;
}

// After the agents: the decision, the rules, the order.
function afterRun(run) {
  const d = decisionOf(run);
  const latest = state.decisions.find((x) => String(x.ticker).toUpperCase() === String(run.ticker).toUpperCase());
  const isLatest = latest && latest.id === run.id;
  const action = isLatest ? planFor(String(run.ticker).toUpperCase()) : null;
  const k = action ? KIND[action.kind] || { label: action.kind, cls: "" } : null;
  const ordersLog = (desk.auto?.log || []).filter((l) => new RegExp(`^(ENTER|EXIT|TRIM|MOVE_STOP|CANCEL) ${run.ticker}:`).test(l.msg) && l.at.slice(0, 10) >= run.trade_date);
  const failed = run.status === "error";
  const decision = step({
    n: "", name: "Final decision", status: d ? "done" : failed ? "error" : "pending",
    desc: d ? "The Portfolio Manager's rating, with entry, stop and target read from its text." : failed ? esc(run.error || "Run failed.") : "Waiting for the Portfolio Manager.",
    extra: d ? rating(d.rating) : "",
  });
  const rules = step({
    n: "", name: "Execution rules", status: action ? "done" : d ? (isLatest ? "pending" : "skipped") : "pending",
    desc: action ? `${esc(action.summary)}` : d && !isLatest ? "A newer decision on this ticker replaced this one." : "Fixed rules decide whether, how much, and with what protection.",
    extra: k ? `<span class="badge ${k.cls}">${esc(k.label)}</span>` : "",
    detail: action ? `<div class="wf-detail">${checks(action, true)}</div>` : "",
  });
  const orders = step({
    n: "", name: "Order", status: ordersLog.length ? "done" : action?.kind === "ENTER" ? "pending" : d ? "skipped" : "pending",
    desc: ordersLog.length ? ordersLog.map((o) => esc(o.msg)).join(" · ") : action?.kind === "ENTER" ? "Sent by the autopilot after the close, with its stop and target attached." : "No order for this call.",
  });
  return `<li class="wf-stage"><div class="wf-stage-head"><span class="wf-icon s-${d ? "done" : "pending"}">${ICON[d ? "done" : "pending"]}</span>
      <b>6 · Decision to order</b><span class="note">The agents pick a direction; code decides whether, how much, and how it is protected.</span></div>
    <ol class="wf">${decision}${rules}${orders}</ol></li>`;
}

// One row: status icon, name, description, time, duration; expandable when there is detail.
function step({ n, name, status: st, desc = "", time = "", dur = "", offset = "", extra = "", detail: body = "" }) {
  const row = `<span class="wf-icon s-${st}">${ICON[st] || "–"}</span>
    <span class="wf-n">${n}</span>
    <span class="wf-main"><span class="wf-title"><b>${esc(name)}</b> ${extra}</span><span class="wf-desc">${desc}</span></span>
    <span class="wf-time">${esc(time)}${offset ? `<span class="muted"> ${esc(offset)}</span>` : ""}</span>
    <span class="wf-dur">${esc(dur)}</span>`;
  return body
    ? `<li class="wf-step s-${st}"><details><summary>${row}</summary>${body}</details></li>`
    : `<li class="wf-step s-${st}"><div class="wf-row">${row}</div></li>`;
}
