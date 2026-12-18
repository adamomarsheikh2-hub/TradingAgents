// System: model spend, models, data sources, and a live check of the news feed.
import { state, changed } from "../store.js";
import { api } from "../api.js";
import { esc } from "../format.js";
import { panel, pageHead, stats, kv, table, empty } from "../ui.js";

export const title = "System";

let news = { status: "idle", ticker: "NVDA", result: null, error: null };
const usd = (v, d = 2) => (v == null ? "—" : `$${Number(v).toFixed(d)}`);

export function render() {
  const c = state.config;
  if (!c) return pageHead("System") + empty(state.error || "Loading configuration…");
  const vendors = Object.entries(c.data_vendors || {}).map(([k, v]) => [k.replace(/_/g, " "), `<span class="mono">${esc(v)}</span>`]);
  const tools = Object.entries(c.tool_vendors || {}).map(([k, v]) => [k, `<span class="mono">${esc(v)}</span>`]);
  return `${pageHead("System", "Manual runs, models, spend and data sources.")}
    ${panel("Run an analysis", `<div class="toolbar" style="margin:0">
        <span class="note grow">Runs all agents on one ticker now, outside the nightly cycle. Needs the 6-digit run PIN and uses your Claude plan's usage.
          ${c.pin_set ? "" : `<br><span class="warn">No PIN is set: add RUN_PIN (6 digits) to the Railway variables.</span>`}</span>
        <button class="btn primary" data-action="open-launch">New run</button>
      </div>`)}
    <div class="mt"></div>
    ${spend()}
    <div class="grid cols-2">
      ${panel("Models", kv([
        ["Provider", `<span class="mono">${esc(c.provider)}</span>`],
        ["Quick model", `<span class="mono">${esc(c.quick_model)}</span> <span class="muted">analysts, researchers, trader, risk</span>`],
        ["Deep model", `<span class="mono">${esc(c.deep_model)}</span> <span class="muted">research and portfolio managers</span>`],
        ["Debate rounds", esc(c.max_debate_rounds)],
        ["Risk rounds", esc(c.max_risk_rounds)],
        ["Engine", `TradingAgents ${esc(c.version || "")}`],
        ["Run PIN", c.pin_set ? "Set (6 digits, 5 tries then a 15-minute lock)" : "Not set: add RUN_PIN in Railway"],
      ]))}
      ${panel("Data sources", kv([...vendors, ...tools]))}
    </div>
    <div class="mt">${panel("News feed check", newsCheck(), { aside: "No model cost" })}</div>
    <div class="mt">${panel("Archive and reset", `<div class="toolbar" style="margin:0">
        <span class="note grow">Download every run, report, decision, trade and P&amp;L stat as one zip. Wipe deletes them from the server (needs the run PIN); download first.</span>
        <button class="btn" data-action="archive">Download archive</button>
        <button class="btn" data-action="wipe-all">Wipe history</button>
      </div>`)}</div>
    <div class="mt"><a class="btn" href="/logout">Sign out</a></div>`;
}

export async function downloadArchive() {
  const pin = prompt("Run PIN");
  if (!pin) return;
  const res = await fetch("/api/admin/archive", { headers: { "X-App-Password": pin } });
  if (!res.ok) { const b = await res.json().catch(() => ({})); return alert(`No archive: ${b.detail || res.status}`); }
  const name = (res.headers.get("Content-Disposition") || "").match(/filename="?([^";]+)/)?.[1] || "tradingagents-archive.zip";
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(await res.blob()), download: name });
  a.click();
  URL.revokeObjectURL(a.href);
}

export async function wipeAll() {
  if (!confirm("Delete every run, report, decision, the trade book and the autopilot log from the server? Download the archive first. This cannot be undone.")) return;
  const pin = prompt("Run PIN");
  if (!pin) return;
  const res = await fetch("/api/admin/wipe", { method: "POST", headers: { "X-App-Password": pin } });
  const body = await res.json().catch(() => ({}));
  alert(res.ok ? "Wiped. The page will reload." : `Not wiped: ${body.detail || res.status}`);
  if (res.ok) location.reload();
}

function spend() {
  const s = state.llm;
  if (!s) return panel("Model spend", empty("Loading…"));
  if (!s.tracked) return panel("Model spend", `<p class="note">${esc(s.detail || "")} Provider: ${esc(s.provider)}.</p>`);
  const k = s.key || {};
  const pctUsed = s.total_credits ? Math.min(100, (s.total_usage / s.total_credits) * 100) : null;
  const prices = Object.entries(s.prices || {}).map(([m, p]) => ({ m, ...p }));
  return `${stats([
      { k: "Balance", v: usd(s.balance), tone: s.balance != null && s.balance < 3 ? "warn" : "", s: s.total_credits != null ? `of ${usd(s.total_credits)} bought` : esc(s.credits_error || "") },
      { k: "Spent today", v: usd(k.usage_daily), s: `This month ${usd(k.usage_monthly)}` },
      { k: "Per run", v: usd(s.est_run_cost, 3), s: `Estimated from ${esc(s.est_from || "—")}` },
      { k: "Runs left", v: String(s.runs_left ?? "—"), s: "At the estimated cost" },
    ])}
    ${s.key_set === false ? `<div class="alert">${esc(s.detail)}</div>` : ""}
    ${s.key_error && s.credits_error ? `<div class="alert">OpenRouter refused the key: ${esc(s.key_error)}</div>` : ""}
    ${panel("OpenRouter", `${pctUsed != null ? `<div class="small">${usd(s.total_usage)} used of ${usd(s.total_credits)}</div><div class="meter"><span style="width:${pctUsed}%"></span></div>` : ""}
      ${prices.length ? `<div style="margin:12px -14px -12px;border-top:1px solid var(--border)">${table([
        { label: "Model", cell: (p) => `<span class="mono">${esc(p.m)}</span>` },
        { label: "Role", cell: (p) => [p.m === s.quick_model && "quick", p.m === s.deep_model && "deep"].filter(Boolean).join(" + ") },
        { label: "$ / M input", cls: "r", cell: (p) => usd(p.in) },
        { label: "$ / M output", cls: "r", cell: (p) => usd(p.out) },
      ], prices)}</div>` : ""}`, { aside: "Refreshed every minute" })}
    <div class="mt"></div>`;
}

function newsCheck() {
  const form = `<form class="toolbar" data-form="news">
    <input class="input" name="ticker" value="${esc(news.ticker)}" maxlength="16" aria-label="Ticker" style="width:140px;text-transform:uppercase">
    <button class="btn" ${news.status === "loading" ? "disabled" : ""}>${news.status === "loading" ? "Checking…" : "Check news"}</button>
    <span class="note">Fetches headlines through the configured chain, exactly as the News Analyst does.</span>
  </form>`;
  if (news.error) return form + `<div class="alert">${esc(news.error)}</div>`;
  if (!news.result) return form;
  const r = news.result;
  return form + kv([["Chain", esc(r.chain)], ["Served by", esc(r.source)], ["Articles", `${r.articles} · ${esc(r.window.join(" to "))}`]])
    + `<ol class="headlines">${r.headlines.map((h) => `<li>${esc(h)}</li>`).join("")}</ol>`;
}

export async function onSubmit(form) {
  if (form.dataset.form !== "news") return;
  news = { ...news, ticker: form.ticker.value.trim().toUpperCase() || "NVDA", status: "loading", error: null };
  changed();
  try { news.result = await api.newsCheck(news.ticker, state.password); } catch (err) { news.error = err.message; news.result = null; }
  news.status = "idle";
  changed();
}
