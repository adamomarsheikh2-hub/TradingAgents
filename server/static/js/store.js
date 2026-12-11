// App state: config, run summaries, the run in focus with its events, and the
// agent state derived from those events. Pages read it; nothing else writes it.
import { api, follow } from "./api.js";
import { AGENTS } from "./catalog.js";

const listeners = new Set();
let queued = false;

export const state = {
  config: null,
  runs: [],            // summaries, newest first
  decisions: [],
  details: {},         // id -> run with events
  focusId: null,       // run shown on the agents page
  liveId: null,        // run in progress, if any
  sample: false,       // focus is the bundled sample run
  selectedAgent: null, // inspector open on this agent
  password: "",
  llm: null,            // model spend: provider, prices, OpenRouter balance
  error: null,
  inspectRun: null,     // run the agent drawer reads, when not the focus run
  chartRange: pref("chartRange", "6M"),
  chartMode: pref("chartMode", "candle"),
  decisionFilter: { side: "all", q: "" },
  pnlFilter: "all",
};

// Small view preferences survive a reload; storage may be unavailable.
function pref(key, fallback) {
  try { return localStorage.getItem(key) || fallback; } catch { return fallback; }
}
export function setPref(key, value) {
  state[key] = value;
  try { localStorage.setItem(key, value); } catch { /* fine without it */ }
}

export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
// Many events can land in one frame; render once per frame.
export function changed() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; listeners.forEach((fn) => fn(state)); });
}

export const focusRun = () => state.details[state.focusId] || null;

// The model balance changes slowly; a minute between checks is plenty.
export async function refreshSpend() {
  try { state.llm = await api.llm(); } catch { /* keep the last reading */ }
  changed();
}

let stopFollowing = null;

export async function load() {
  try {
    const [config, runs, decisions] = await Promise.all([api.config(), api.runs(), api.decisions()]);
    Object.assign(state, { config, runs, decisions, error: null });
  } catch (err) {
    state.error = err.message;
  }
  const live = state.runs.find((r) => r.status === "running" || r.status === "queued");
  const latest = live || state.runs[0];
  if (latest) await setFocus(latest.id);
  else await useSample();
  changed();
}

async function refreshLists() {
  try {
    const [runs, decisions] = await Promise.all([api.runs(), api.decisions()]);
    Object.assign(state, { runs, decisions });
  } catch { /* keep what we have */ }
  changed();
}

async function useSample() {
  const run = await api.sample().catch(() => null);
  if (!run) return;
  run.sample = true;
  state.details[run.id] = run;
  state.focusId = run.id;
  state.sample = true;
}

export async function setFocus(id) {
  if (!state.details[id]) state.details[id] = await api.run(id);
  state.focusId = id;
  state.sample = !!state.details[id].sample;
  const run = state.details[id];
  if (stopFollowing) { stopFollowing(); stopFollowing = null; }
  if (run.status === "running" || run.status === "queued") {
    state.liveId = id;
    stopFollowing = follow(id, run.events.length, (e) => {
      if (e.seq < run.events.length) return;   // replayed after a reconnect
      run.events.push(e);
      if (e.type === "stats") run.stats = { llm_calls: e.llm_calls, tool_calls: e.tool_calls, tokens_in: e.tokens_in, tokens_out: e.tokens_out };
      if (e.type === "run_finished" || e.type === "run_failed") {
        run.status = e.type === "run_finished" ? "done" : "error";
        run.rating = e.rating || run.rating;
        run.stats = e.stats || run.stats;
        state.liveId = null;
        refreshLists();
      }
      changed();
    });
  }
  changed();
}

export async function launch({ ticker, trade_date, analysts }) {
  const run = await api.start({ ticker, trade_date, analysts }, state.password);
  state.runs = [run, ...state.runs];
  state.details[run.id] = { ...run, events: [] };
  await setFocus(run.id);
  return run;
}

export async function loadRun(id) {
  if (!state.details[id]) { state.details[id] = await api.run(id); changed(); }
  return state.details[id];
}

// ------------------------------------------------------------ derivations
const blankAgent = (a) => ({
  ...a, status: "idle", started: null, ended: null, tools: [], messages: [], outputs: {},
  lastText: "", lastAt: null, thinking: false,
});

// Each agent's state in a run, from its events.
export function agentsOf(run) {
  const by = Object.fromEntries(AGENTS.map((a) => [a.name, blankAgent(a)]));
  if (!run) return by;
  const onDuty = new Set();
  for (const e of run.events || []) {
    if (e.type === "run_started") {
      (e.analysts || []).forEach((n) => onDuty.add(n));
      for (const a of AGENTS) if (a.team !== "analysts" || a.name === "Memory Log") onDuty.add(a.name);
      continue;
    }
    const a = by[e.agent];
    if (!a) continue;
    switch (e.type) {
      case "agent_working": a.status = "working"; a.started = a.started || e.t; a.lastAt = e.t; a.lastText = "On station"; break;
      case "agent_thinking": a.thinking = true; a.lastAt = e.t; break;
      case "tool_call": a.tools.push({ tool: e.tool, args: e.args || {}, t: e.t }); a.lastAt = e.t; a.lastText = `Calling ${e.tool}`; break;
      case "message": a.messages.push({ text: e.text, t: e.t }); a.lastAt = e.t; a.lastText = e.text; break;
      case "agent_done": a.status = "done"; a.ended = e.t; a.thinking = false; Object.assign(a.outputs, e.outputs || {}); a.lastAt = e.t; break;
      case "agent_error": a.status = "error"; a.error = e.error; a.lastAt = e.t; break;
    }
  }
  if (onDuty.size) for (const a of Object.values(by)) if (!onDuty.has(a.name)) a.status = "off";
  if (run.status === "error") for (const a of Object.values(by)) if (a.status === "working") a.status = "error";
  return by;
}

export const decisionOf = (run) => (run?.events || []).find((e) => e.type === "decision") || null;
export const startOf = (run) => run?.events?.[0]?.t || run?.created || null;
export const endOf = (run) => run?.finished || (run?.events?.length ? run.events[run.events.length - 1].t : null);
