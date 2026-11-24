// Boot and routing. Pages live in ./pages and export render(params); to add a
// page, import it here and give it a route and a nav entry in index.html.
import { state, subscribe, changed, load, setFocus, loadRun, focusRun, refreshSpend } from "./store.js";
import { AGENT } from "./catalog.js";
import { esc, clock, plain, clip, compact } from "./format.js";
import * as overview from "./pages/overview.js";
import * as graph from "./pages/graph.js";
import { mountViz } from "./viz/mount.js";
import * as agents from "./pages/agents.js";
import * as runs from "./pages/runs.js";
import * as run from "./pages/run.js";
import * as decisions from "./pages/decisions.js";
import * as system from "./pages/system.js";
import * as execution from "./pages/execution.js";
import * as inspector from "./components/inspector.js";
import * as launchDialog from "./components/launch.js";

const ROUTES = [
  [/^#\/?$|^#\/overview$/, overview],
  [/^#\/graph$/, graph],
  [/^#\/agents$/, agents],
  [/^#\/runs$/, runs],
  [/^#\/runs\/([\w-]+)$/, run, (m) => ({ id: m[1] })],
  [/^#\/decisions$/, decisions],
  [/^#\/execution$/, execution],
  [/^#\/system$/, system],
];

const $ = (id) => document.getElementById(id);

function route() {
  const hash = location.hash || "#/overview";
  for (const [re, page, params] of ROUTES) {
    const m = hash.match(re);
    if (m) return { page, params: params ? params(m) : {}, hash };
  }
  return { page: overview, params: {}, hash: "#/overview" };
}

// Live updates call softRender: it leaves alone a form being typed in and an
// open launch dialog, so nothing the user is entering gets wiped.
function softRender() {
  const typing = document.activeElement?.matches("input, select, textarea");
  if (typing || launchDialog.isOpen()) { renderTop(); return; }
  render();
}

function render() {
  const { page, params, hash } = route();
  if (page === run && params.id && !state.details[params.id]) loadRun(params.id).catch(() => {});
  $("page-title").textContent = page.title;
  $("page").innerHTML = page.render(params);
  mountViz($("page"), { onPickAgent: (name) => { state.selectedAgent = name; render(); } });
  $("overlay").innerHTML = inspector.render() + launchDialog.render();
  document.querySelectorAll(".nav a").forEach((a) => {
    const target = a.getAttribute("href");
    a.classList.toggle("active", hash === target || (target === "#/runs" && hash.startsWith("#/runs/")));
  });
  renderTop();
}

function renderTop() {
  const c = state.config;
  const live = state.liveId ? state.details[state.liveId] : null;
  $("engine").innerHTML = live
    ? `<span class="pill live"><i></i>LIVE · ${esc(live.ticker)}</span>`
    : `<span class="pill"><i></i>${state.error ? "OFFLINE" : "IDLE"}</span>`;
  $("models").textContent = c ? `${c.provider} · ${c.quick_model} / ${c.deep_model}` : "—";
  const tokens = state.runs.reduce((n, r) => n + (r.stats?.tokens_in || 0) + (r.stats?.tokens_out || 0), 0);
  $("tokens").textContent = compact(tokens);
  $("runs-count").textContent = state.runs.length;
  const llm = state.llm;
  const credits = $("credits");
  if (llm?.tracked && llm.balance != null) {
    credits.hidden = false;
    credits.className = `pill dim ${llm.balance < 1 ? "low" : llm.balance < 3 ? "warn" : ""}`;
    credits.innerHTML = `<span class="muted">credits</span> <b class="mono">$${llm.balance.toFixed(2)}</b>`;
    credits.title = llm.runs_left != null ? `about ${llm.runs_left} runs left at $${llm.est_run_cost} a run` : "";
  } else credits.hidden = true;

  // The event strip: the focus run's latest moves, newest first.
  const fr = focusRun();
  const events = (fr?.events || []).filter((e) => ["tool_call", "agent_done", "agent_working", "decision", "run_failed"].includes(e.type)).slice(-14).reverse();
  $("strip").innerHTML = events.length ? events.map((e) => {
    const meta = AGENT[e.agent];
    const code = meta ? `<b style="color:${meta.color}">${esc(meta.code)}</b>` : `<b>SYS</b>`;
    const what = e.type === "tool_call" ? esc(e.tool)
      : e.type === "agent_done" ? "reported" : e.type === "agent_working" ? "on station"
      : e.type === "decision" ? `DECISION ${esc(e.rating)}` : esc(clip(plain(e.error || ""), 60));
    return `<span class="strip-item"><span class="mono muted">${clock(e.t)}</span>${code}${what}</span>`;
  }).join("") : `<span class="muted">No activity yet.</span>`;
}

// One listener for every click and form on the page.
document.addEventListener("click", async (ev) => {
  const row = ev.target.closest("tr[data-href]");
  if (row) { location.hash = row.dataset.href; return; }
  const el = ev.target.closest("[data-action]");
  if (!el) return;
  const action = el.dataset.action;
  if (action === "inspect") { state.selectedAgent = el.dataset.agent; render(); }
  else if (action === "close-inspector") { state.selectedAgent = null; render(); }
  else if (action === "open-launch") { launchDialog.show(); render(); }
  else if (action === "close-launch") { launchDialog.hide(); render(); }
  else if (action === "toggle-nav") document.body.classList.toggle("nav-open");
  else if (action === "replan") execution.onAction(action);
});
document.addEventListener("change", async (ev) => {
  if (ev.target.matches("[data-action=focus-run]")) {
    const id = ev.target.value;
    if (state.details[id]?.sample) return;
    await setFocus(id);
  }
});
document.addEventListener("submit", (ev) => {
  const form = ev.target.closest("form[data-form]");
  if (!form) return;
  ev.preventDefault();
  if (form.dataset.form === "launch") launchDialog.submit(form, render);
  else system.onSubmit(form);
});
document.addEventListener("keydown", (ev) => {
  if (ev.key !== "Escape") return;
  if (launchDialog.isOpen()) launchDialog.hide();
  else state.selectedAgent = null;
  render();
});
window.addEventListener("hashchange", () => { document.body.classList.remove("nav-open"); render(); });

subscribe(softRender);
setInterval(() => { $("clock").textContent = new Date().toLocaleTimeString([], { hour12: false }); if (state.liveId) changed(); }, 1000);
render();
load();
refreshSpend();
setInterval(refreshSpend, 60000);
