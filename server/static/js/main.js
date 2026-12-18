// Boot and routing. Pages live in ./pages and export title and render(params);
// to add one, import it here, give it a route, and add a tab in index.html.
import { state, subscribe, changed, load, setFocus, loadRun, refreshSpend, setPref } from "./store.js";
import { desk, universe } from "./desk.js";
import { esc, usd, isoTime } from "./format.js";
import { mountViz } from "./viz/mount.js";
import * as dashboard from "./pages/dashboard.js";
import * as ticker from "./pages/ticker.js";
import * as trading from "./pages/trading.js";
import * as decisions from "./pages/decisions.js";
import * as runs from "./pages/runs.js";
import * as run from "./pages/run.js";
import * as agents from "./pages/agents.js";
import * as system from "./pages/system.js";
import * as workflow from "./pages/workflow.js";
import * as pnl from "./pages/pnl.js";
import * as inspector from "./components/inspector.js";
import * as launchDialog from "./components/launch.js";

const ROUTES = [
  [/^#\/?$/, dashboard, null, "#/"],
  [/^#\/t\/([\w.\-^=]+)$/i, ticker, (m) => ({ ticker: decodeURIComponent(m[1]) }), "#/"],
  [/^#\/(trading|execution)$/, trading, null, "#/trading"],
  [/^#\/pnl$/, pnl, null, "#/pnl"],
  [/^#\/decisions$/, decisions, null, "#/decisions"],
  [/^#\/runs$/, runs, null, "#/runs"],
  [/^#\/runs\/([\w-]+)$/, run, (m) => ({ id: m[1] }), "#/runs"],
  [/^#\/agents$/, agents, null, "#/agents"],
  [/^#\/workflow(?:\/([\w-]+))?$/, workflow, (m) => ({ id: m[1] }), "#/workflow"],
  [/^#\/system$/, system, null, "#/system"],
];

const $ = (id) => document.getElementById(id);
let lastHash = null;

function route() {
  const hash = location.hash || "#/";
  for (const [re, page, params, tab] of ROUTES) {
    const m = hash.match(re);
    if (m) return { page, params: params ? params(m) : {}, tab };
  }
  return { page: dashboard, params: {}, tab: "#/" };
}

// Live updates call softRender: it leaves alone a form being typed in and an
// open dialog, so nothing the user is entering gets wiped.
function softRender() {
  const el = document.activeElement;
  const typing = el?.matches("input, select, textarea") && !el.dataset.input;
  if (typing || launchDialog.isOpen()) { renderHeader(); return; }
  render();
}

function render() {
  const { page, params, tab } = route();
  if ((page === run || page === workflow) && params.id && !state.details[params.id]) loadRun(params.id).catch(() => {});
  // Keep focus and caret in a filter box across the re-render.
  const active = document.activeElement?.dataset?.input ? document.activeElement : null;
  const caret = active ? [active.id, active.selectionStart] : null;
  const scroll = [...document.querySelectorAll(".scroll")].map((n) => n.scrollTop);
  const opened = [...$("page").querySelectorAll("details")].map((d) => d.open);
  const samePage = location.hash === lastHash;
  lastHash = location.hash;

  $("page").innerHTML = page.render(params);
  mountViz($("page"));
  $("overlay").innerHTML = inspector.render() + launchDialog.render();
  if (samePage) $("page").querySelectorAll("details").forEach((d, i) => { if (i < opened.length) d.open = opened[i]; });
  document.querySelectorAll(".scroll").forEach((n, i) => { if (scroll[i]) n.scrollTop = scroll[i]; });
  if (caret) { const el = $(caret[0]); if (el) { el.focus(); el.setSelectionRange(caret[1], caret[1]); } }
  document.querySelectorAll("#tabs a").forEach((a) => a.classList.toggle("active", a.getAttribute("href") === tab));
  document.title = page === ticker ? `${params.ticker.toUpperCase()} · TradingAgents` : `${page.title} · TradingAgents`;
  renderHeader();
}

function renderHeader() {
  const live = state.liveId ? state.details[state.liveId] : null;
  const b = desk.broker, llm = state.llm;
  const items = [];
  if (live) items.push(`<span>Running <b>${esc(live.ticker)}</b></span>`);
  else if (desk.auto?.enabled) items.push(`<span title="Autopilot next run">Autopilot <b>${esc(isoTime(desk.auto.next_run).slice(6))}</b> NY</span>`);
  if (b && "market_open" in b) items.push(`<span>Market <b>${b.market_open ? "open" : "closed"}</b></span>`);
  if (llm?.tracked && llm.balance != null) items.push(`<a href="#/system" title="${llm.runs_left != null ? `About ${llm.runs_left} runs left` : ""}" style="color:inherit">Credits <b class="${llm.balance < 3 ? "warn" : ""}">${usd(llm.balance)}</b></a>`);
  if (state.error) items.push(`<span class="neg">Offline</span>`);
  $("hdr-meta").innerHTML = items.join("");
  $("runs-count").textContent = state.runs.length || "";
  const list = $("tickers"), names = universe();
  if (list.childElementCount !== names.length) list.innerHTML = names.map((t) => `<option value="${esc(t)}">`).join("");
}

function setTheme() {
  const root = document.documentElement;
  const dark = root.dataset.theme ? root.dataset.theme === "dark" : true;
  root.dataset.theme = dark ? "light" : "dark";
  try { localStorage.setItem("theme", root.dataset.theme); } catch { /* fine */ }
  render();
}

// One listener for every click and form on the page.
document.addEventListener("click", (ev) => {
  const row = ev.target.closest("tr[data-href]");
  if (row && !ev.target.closest("a, button, summary")) { location.hash = row.dataset.href; return; }
  const el = ev.target.closest("[data-action]");
  if (!el) return;
  const action = el.dataset.action;
  if (action === "inspect") { state.selectedAgent = el.dataset.agent; state.inspectRun = route().params.id || null; render(); }
  else if (action === "close-inspector") { state.selectedAgent = null; render(); }
  else if (action === "open-launch") { launchDialog.show(el.dataset.ticker || ""); render(); }
  else if (action === "close-launch") { launchDialog.hide(); render(); }
  else if (action === "theme") setTheme();
  else if (action === "range") { setPref("chartRange", el.dataset.value); render(); }
  else if (action === "mode") { setPref("chartMode", el.dataset.value); render(); }
  else if (action === "decision-side") { state.decisionFilter.side = el.dataset.value; render(); }
  else if (action === "wipe-all") { import("./pages/system.js").then((m) => m.wipeAll()); }
  else if (action === "archive") { import("./pages/system.js").then((m) => m.downloadArchive()); }
  else if (action === "replan") { trading.onAction(action); render(); }
  else if (action.startsWith("pnl-")) { pnl.onAction(action, el); render(); }
});
document.addEventListener("input", (ev) => {
  if (ev.target.dataset.input === "decision-q") { state.decisionFilter.q = ev.target.value; render(); }
});
document.addEventListener("change", async (ev) => {
  if (ev.target.matches("[data-action=workflow-run]")) { location.hash = `#/workflow/${ev.target.value}`; return; }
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
  else if (form.dataset.form === "search") {
    const t = form.q.value.trim().toUpperCase();
    if (t) { form.q.value = ""; form.q.blur(); location.hash = `#/t/${encodeURIComponent(t)}`; }
  } else system.onSubmit(form);
});
document.addEventListener("keydown", (ev) => {
  const typing = ev.target.matches?.("input, select, textarea");
  if (ev.key === "/" && !typing) { ev.preventDefault(); document.querySelector(".search input").focus(); return; }
  if (ev.key !== "Escape") return;
  if (launchDialog.isOpen()) launchDialog.hide();
  else if (state.selectedAgent) state.selectedAgent = null;
  else if (typing) { ev.target.blur(); return; }
  render();
});
window.addEventListener("hashchange", () => { state.selectedAgent = null; render(); window.scrollTo(0, 0); });

subscribe(softRender);
// While a run is live, its elapsed times tick once a second.
setInterval(() => { if (state.liveId) changed(); }, 1000);
render();
load();
refreshSpend();
setInterval(refreshSpend, 60000);
