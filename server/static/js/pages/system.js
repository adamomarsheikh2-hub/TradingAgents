// System: models, data sources, settings, and a live check of the news feed.
import { state, changed } from "../store.js";
import { api } from "../api.js";
import { esc } from "../format.js";
import { panel, kv, empty } from "../ui.js";

export const title = "System";

let news = { status: "idle", ticker: "NVDA", result: null, error: null };

export function render() {
  const c = state.config;
  if (!c) return empty(state.error || "Loading configuration…");
  const vendors = Object.entries(c.data_vendors || {}).map(([k, v]) => [k.replace(/_/g, " "), `<span class="mono">${esc(v)}</span>`]);
  const tools = Object.entries(c.tool_vendors || {}).map(([k, v]) => [k, `<span class="mono">${esc(v)}</span>`]);

  return `<div class="cols-2">
      ${panel("Models", kv([
        ["Provider", `<span class="mono">${esc(c.provider)}</span>`],
        ["Quick model", `<span class="mono">${esc(c.quick_model)}</span> <span class="muted small">analysts, researchers, trader, risk</span>`],
        ["Deep model", `<span class="mono">${esc(c.deep_model)}</span> <span class="muted small">research manager, portfolio manager</span>`],
        ["Debate rounds", `<span class="mono">${esc(c.max_debate_rounds)}</span>`],
        ["Risk rounds", `<span class="mono">${esc(c.max_risk_rounds)}</span>`],
        ["Engine", `<span class="mono">TradingAgents ${esc(c.version || "")}</span>`],
      ]))}
      ${panel("Data sources", kv([...vendors, ...(tools.length ? [["— tool overrides —", ""], ...tools] : [])]))}
    </div>
    <div class="cols-2">
      ${panel("News feed check", newsCheck(), { aside: `<span class="muted small">no LLM cost</span>` })}
      ${panel("Access", kv([
        ["Launch password", c.password_required ? `<span class="c-pos">required</span>` : `<span class="c-warn">not set: anyone with the URL can launch runs</span>`],
        ["Your session", state.password ? `<span class="c-pos">password entered</span>` : `<span class="muted">none</span>`],
      ]) + `<p class="muted small">Set APP_PASSWORD in Railway to require a password for launching runs and checks.</p>`)}
    </div>`;
}

function newsCheck() {
  const form = `<form class="inline-form" data-form="news">
    <input class="input mono" name="ticker" value="${esc(news.ticker)}" maxlength="16" aria-label="Ticker">
    <button class="btn" ${news.status === "loading" ? "disabled" : ""}>${news.status === "loading" ? "Checking…" : "Check"}</button>
  </form>`;
  if (news.error) return form + `<div class="alert">${esc(news.error)}</div>`;
  if (!news.result) return form + `<p class="muted small">Fetches ticker news through the configured chain, exactly as the News Analyst does.</p>`;
  const r = news.result;
  return form + `<div class="news-meta"><span>chain <b class="mono">${esc(r.chain)}</b></span><span>served by <b class="mono">${esc(r.source)}</b></span><span><b>${r.articles}</b> articles · ${esc(r.window.join(" → "))}</span></div>
    <ol class="headlines">${r.headlines.map((h) => `<li>${esc(h)}</li>`).join("")}</ol>`;
}

export async function onSubmit(form) {
  if (form.dataset.form !== "news") return;
  news = { ...news, ticker: form.ticker.value.trim().toUpperCase() || "NVDA", status: "loading", error: null };
  changed();
  try { news.result = await api.newsCheck(news.ticker, state.password); }
  catch (err) { news.error = err.message; news.result = null; }
  news.status = "idle";
  changed();
}
