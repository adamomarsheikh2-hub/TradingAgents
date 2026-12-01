// Execution: today's dry-run plan from the rules, and the policy behind it.
import { state, changed } from "../store.js";
import { api } from "../api.js";
import { esc, num } from "../format.js";
import { panel, kpi, kv, empty } from "../ui.js";

export const title = "Execution";

let plan = null, loading = false, error = null;
let broker = null, brokerError = null, auto = null;

function load() {
  if (loading) return;
  loading = true;
  api.plan().then((p) => { plan = p; error = null; }).catch((e) => { error = e.message; })
    .finally(() => { loading = false; changed(); });
  api.broker().then((b) => { broker = b; brokerError = null; }).catch((e) => { brokerError = e.message; }).finally(changed);
  api.autopilot().then((a) => { auto = a; }).catch(() => {}).finally(changed);
}
// The autopilot works on its own; refresh its panel while the page is open.
setInterval(() => { if (location.hash === "#/execution") api.autopilot().then((a) => { auto = a; changed(); }).catch(() => {}); }, 30000);

const TONE = { ENTER: "pos", EXIT: "neg", TRIM: "warn", MOVE_STOP: "cyan", HOLD: "muted", REANALYSE: "cyan", SIT_OUT: "muted" };

export function render() {
  if (!plan && !error) { load(); return `<div class="loading">Running today's rules…</div>`; }
  if (error) return `<div class="alert">${esc(error)}</div>${brokerPanel()}`;
  const p = plan.policy, x = plan.exposure, a = plan.account;
  const counts = plan.actions.reduce((m, act) => ({ ...m, [act.kind]: (m[act.kind] || 0) + 1 }), {});

  const kpis = `<div class="kpis">
    ${kpi("Autopilot", auto?.enabled ? `<span class="c-pos">ON</span>` : `<span class="c-warn">OFF</span>`, auto?.enabled ? `${esc(plan.mode)} · ${esc(p.broker)} · next ${esc(String(auto.next_run || "—").slice(5, 16).replace("T", " "))} NY` : "set EXEC_AUTO=on")}
    ${kpi("Equity", "$" + num(Math.round(a.equity)), `peak $${num(Math.round(a.peak_equity))}${a.halted ? " · HALTED" : ""}`)}
    ${kpi("Leverage after plan", `${x.leverage_after ?? 0}x`, `cap ${p.leverage_cap}x${p.allow_margin ? " (margin on)" : " (no margin)"}`)}
    ${kpi("Entries", num(counts.ENTER || 0), `${counts.SIT_OUT || 0} sat out`)}
    ${kpi("Exits / trims", num((counts.EXIT || 0) + (counts.TRIM || 0)), `${counts.MOVE_STOP || 0} stops raised`)}
    ${kpi("To analyse", num(plan.analyse.length), `budget ${p.max_analyses_per_day}/day`)}
  </div>`;

  const actions = plan.actions.length ? plan.actions.map(action).join("") : empty("No decisions or positions to act on.");
  const queue = plan.analyse.length || plan.analyse_later.length
    ? `<ol class="queue">${plan.analyse.map((t) => `<li><b class="mono">${esc(t)}</b><span class="muted">today</span></li>`).join("")}${plan.analyse_later.map((t) => `<li class="later"><b class="mono">${esc(t)}</b><span class="muted">over budget, tomorrow</span></li>`).join("")}</ol>`
    : empty("Nothing due. Add names with EXEC_WATCHLIST.");

  return `${kpis}
    <div class="cols-2-1">
      <div class="stack">
        ${panel(`plan preview · ${plan.date}`, actions, { aside: `<button class="btn ghost small-btn" data-action="replan">Refresh</button>` })}
        ${autopilotPanel()}
      </div>
      <div class="stack">
        ${brokerPanel()}
        ${panel("analysis queue", queue)}
        ${panel("policy", policyTable(p), { aside: `<span class="muted small">EXEC_* variables</span>` })}
      </div>
    </div>
    ${plan.missing_prices?.length ? `<div class="alert">No prices for ${esc(plan.missing_prices.join(", "))}: skipped.</div>` : ""}
    <p class="muted small">The agents choose direction; these fixed rules choose whether, how much, and with what protection. Research output, not financial advice.</p>`;
}

function action(a) {
  const tone = TONE[a.kind] || "muted";
  const o = a.order;
  const order = o ? `<div class="order-line mono">${o.type === "bracket"
    ? `${o.side === "sell" ? "SHORT" : "BUY"} ${o.qty} ${esc(o.symbol)} · limit ${o.entry.price} · stop ${o.stop_loss} · tp ${o.take_profit} · risk $${num(o.risk)} · value $${num(o.value)} · ${esc(o.entry.time_in_force)}`
    : esc(Object.entries(o).map(([k, v]) => `${k} ${v}`).join(" · "))}</div>` : "";
  const checks = a.checks.length > 1 ? `<details class="checks-list"><summary>${a.checks.filter((c) => c.ok).length}/${a.checks.length} rules passed</summary>
      <ul>${a.checks.map((c) => `<li class="${c.ok ? "ok" : "no"}"><span>${c.ok ? "✓" : "✕"}</span><b>${esc(c.rule)}</b><em>${esc(c.detail)}</em></li>`).join("")}</ul>
    </details>` : a.checks.map((c) => `<div class="muted small">${esc(c.detail)}</div>`).join("");
  return `<div class="act">
    <div class="act-head"><span class="act-kind k-${tone}">${esc(a.kind.replace("_", " "))}</span><b class="mono">${esc(a.ticker)}</b><span>${esc(a.summary)}</span></div>
    ${order}${checks}
  </div>`;
}

function policyTable(p) {
  return kv([
    ["Risk per trade", `${p.risk_per_trade_pct}% of equity`],
    ["Overweight size", `${p.overweight_size * 100}% of a Buy`],
    ["Max position", `${p.max_position_pct}% of equity`],
    ["Min reward : risk", `${p.min_reward_risk}`],
    ["Stop range", `${p.min_stop_atr}–${p.max_stop_atr} ATR (fallback ${p.fallback_stop_atr} ATR)`],
    ["Max chase", `+${p.max_chase_pct}% over entry`],
    ["Decision max age", `${p.max_decision_age_days} days`],
    ["Max positions", `${p.max_open_positions}`],
    ["Leverage", `${p.leverage_cap}x ${p.allow_margin ? "(margin allowed)" : "(cash only)"}`],
    ["Shorting", p.allow_short ? "allowed" : "off"],
    ["Daily loss stop", `${p.max_daily_loss_pct}%`],
    ["Drawdown halt", `${p.max_drawdown_pct}% from peak`],
    ["Losing streak", `${p.losing_streak} losses → risk ×${p.streak_risk_factor}`],
    ["Breakeven", `at +${p.breakeven_at_r}R`],
    ["Trail", `${p.trail_atr} ATR under the high`],
    ["Scale out", `${p.scale_out_pct}% at target`],
    ["Time stop", `${p.max_holding_days} days if under ${p.time_stop_min_r}R`],
    ["Re-analyse", `every ${p.reanalyse_every_days} days or ${p.reanalyse_move_atr} ATR move`],
  ].map(([k, v]) => [k, `<span class="mono">${esc(String(v))}</span>`]));
}

function brokerPanel() {
  if (brokerError) return panel("broker", `<div class="alert">${esc(brokerError)}</div><p class="muted small">For Alpaca paper: set EXEC_BROKER=alpaca, ALPACA_API_KEY_ID and ALPACA_API_SECRET_KEY in Railway.</p>`);
  if (!broker) return panel("broker", `<div class="muted small">Connecting…</div>`);
  const rows = broker.broker === "local"
    ? [["Broker", "local paper book"], ["Orders", "journalled, not filled"]]
    : [["Broker", "Alpaca · paper"], ["Account", esc(broker.account_status || "—")], ["Equity", "$" + num(Math.round(broker.equity))],
       ["Buying power", "$" + num(Math.round(broker.buying_power))], ["Market", broker.market_open ? "open" : `closed · opens ${esc(String(broker.next_open || "").slice(0, 16).replace("T", " "))}`],
       ["Trading blocked", broker.trading_blocked ? "YES" : "no"]];
  const journal = (broker.journal || []).slice(-8).reverse().map((j) => `<li><span class="mono muted">${esc(String(j.at || j.date || "").slice(5, 16).replace("T", " "))}</span> ${esc(j.event || j.status || j.type)} <b class="mono">${esc(j.symbol || "")}</b> <span class="muted">${esc([j.qty && `qty ${j.qty}`, j.limit && `@ ${j.limit}`, j.stop && `stop ${j.stop}`, j.r != null && `${j.r}R`, j.reason].filter(Boolean).join(" · "))}</span></li>`).join("");
  return panel("broker", kv(rows.map(([k, v]) => [k, `<span class="mono">${v}</span>`])) + (journal ? `<ol class="journal">${journal}</ol>` : ""));
}

function autopilotPanel() {
  if (!auto) return "";
  const last = auto.last_summary;
  const lastHtml = last && !last.skipped ? `<div class="auto-last">
      <div class="muted small">last cycle ${esc(last.date)} · equity $${num(Math.round(last.equity || 0))}</div>
      <ul class="sent">${(last.orders || []).map((r) => `<li class="r-${esc(r.status)}"><b class="mono">${esc(r.symbol)}</b> ${esc(r.kind)} · <span>${esc(r.status)}</span></li>`).join("") || `<li class="muted">no orders</li>`}</ul>
      ${(last.analysed || []).length ? `<div class="muted small">analysed: ${last.analysed.map((a) => `${esc(a.ticker)} ${esc(a.rating || "—")}`).join(" · ")}</div>` : ""}
    </div>` : last?.skipped ? `<div class="muted small">last: ${esc(last.skipped)}</div>` : "";
  const log = (auto.log || []).slice(-14).reverse().map((l) => `<li><span class="mono muted">${esc(String(l.at).slice(5, 16).replace("T", " "))}</span> ${esc(l.msg)}</li>`).join("");
  return panel("autopilot", kv([
    ["State", auto.enabled ? `<span class="c-pos">ON</span> · ${esc(auto.phase)}` : `<span class="c-warn">OFF</span>`],
    ["Runs at", esc(auto.run_at)],
    ["Next run", esc(String(auto.next_run || "—").replace("T", " "))],
    ["Last done", esc(auto.last_done || "never")],
  ]) + lastHtml + (log ? `<ol class="journal">${log}</ol>` : ""), { aside: `<span class="muted small">after the close, every trading day</span>` });
}

export function onAction(name) {
  if (name === "replan") { plan = null; load(); }
}
