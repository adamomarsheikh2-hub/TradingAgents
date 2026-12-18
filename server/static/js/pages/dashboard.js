// Dashboard: the account in one line, the watchlist with each name's latest
// call and today's plan, open positions, the equity curve, recent activity.
import { state } from "../store.js";
import { desk, quotes, lastOf, universe, latestDecision, planFor } from "../desk.js";
import { esc, usd, price, pct, tone, ago, duration, isoTime } from "../format.js";
import { panel, pageHead, stats, rating, status, table, spark, empty } from "../ui.js";
import { KIND } from "./trading.js";
import { riskBadge } from "../components/chain.js";

export const title = "Dashboard";

export function render() {
  const tickers = universe();
  quotes(tickers);
  return `${pageHead("Dashboard", subline())}
    ${accountStrip()}
    <div class="grid cols-main">
      ${panel("Watchlist", watchlist(tickers), { flush: true, aside: `${tickers.length} symbols · click a row for the chart` })}
      <div class="stack fill">
        ${panel("Positions", positions(), { flush: true, aside: `<a href="#/trading">Trading</a>` })}
        ${panel("Account equity", equityChart(), { aside: "3 months" })}
      </div>
    </div>
    <div class="grid cols-main mt">
      ${panel("Recent runs", recentRuns(), { flush: true, aside: `<a href="#/runs">All runs</a>` })}
      ${panel("Autopilot activity", activity(), { flush: true })}
    </div>`;
}

function subline() {
  const b = desk.broker, a = desk.auto;
  const parts = [];
  if (b?.broker) parts.push(b.broker === "local" ? "Local paper book" : "Alpaca paper");
  if (b && "market_open" in b) parts.push(b.market_open ? "Market open" : `Market closed, opens ${isoTime(b.next_open)}`);
  if (a?.enabled) parts.push(`Autopilot next run ${isoTime(a.next_run)} NY`);
  return parts.map(esc).join(" · ");
}

export function accountStrip() {
  const b = desk.broker || {}, plan = desk.plan, llm = state.llm;
  const dayPl = b.equity != null && b.last_equity ? b.equity - b.last_equity : null;
  const live = state.liveId ? state.details[state.liveId] : null;
  return stats([
    { k: "Equity", v: usd(b.equity ?? plan?.account?.equity, 0), s: plan?.account?.halted ? `<span class="neg">Trading halted</span>` : `Peak ${usd(plan?.account?.peak_equity, 0)}` },
    { k: "Day P&L", v: dayPl == null ? "—" : `${dayPl >= 0 ? "+" : ""}${usd(dayPl, 0)}`, tone: tone(dayPl), s: dayPl == null ? "" : pct((dayPl / b.last_equity) * 100) },
    { k: "Buying power", v: usd(b.buying_power ?? plan?.account?.buying_power, 0), s: b.multiplier ? `${b.multiplier}× margin` : "" },
    { k: "Open positions", v: String(b.positions?.length ?? plan?.account?.positions ?? "—"), s: plan ? `Max ${plan.policy.max_open_positions}` : "" },
    { k: "Planned entries", v: String(plan ? plan.actions.filter((a) => a.kind === "ENTER").length : "—"), s: plan ? `Leverage after ${plan.exposure.leverage_after ?? 0}×` : "" },
    { k: "Agents", v: live ? `Running ${esc(live.ticker)}` : "Idle", s: live ? "Live run in progress" : state.runs[0] ? `Last run ${ago(state.runs[0].created)}` : "" },
    llm?.provider === "claude_code"
      ? { k: "Models", v: "Claude Max", s: `${esc(llm.deep_model || "")} via Claude Code` }
      : { k: "Model credits", v: llm?.balance != null ? usd(llm.balance) : "—", tone: llm?.balance != null && llm.balance < 3 ? "warn" : "", s: llm?.runs_left != null ? `About ${llm.runs_left} runs left` : "" },
  ]);
}

function watchlist(tickers) {
  const rows = tickers.map((t) => ({ t, q: lastOf(t), d: latestDecision(t), a: planFor(t) }));
  return table([
    { label: "Symbol", cell: (r) => `<span class="sym">${esc(r.t)}</span>` },
    { label: "Last", cls: "r", cell: (r) => price(r.q.last) },
    { label: "Chg", cls: "r", cell: (r) => `<span class="${tone(r.q.chg)}">${pct(r.q.chg)}</span>` },
    { label: "3 months", cls: "spark", cell: (r) => spark(r.q.series) },
    { label: "Rating", cell: (r) => rating(r.d?.rating) },
    { label: "Chain", cell: (r) => chainCell(r.t, r.d) },
    { label: "Decided", cell: (r) => `<span class="muted">${r.d ? esc(r.d.trade_date) : "—"}</span>` },
    { label: "Today's plan", cell: (r) => planCell(r.a) },
  ], rows, { href: (r) => `#/t/${r.t}`, empty: "No symbols yet. Set EXEC_WATCHLIST or run an analysis." });
}

function chainCell(t, d) {
  const alarm = desk.chainList?.chains?.[t]?.alarm;
  const risk = d?.chain_risk;
  if (!risk && !alarm) return `<span class="muted">—</span>`;
  return riskBadge(risk) || `<span class="badge ${alarm === "ALERT" ? "neg" : alarm === "WATCH" ? "warn" : ""}" title="Today's chain scan">scan ${esc(alarm.toLowerCase())}</span>`;
}

function planCell(a) {
  if (!a) return `<span class="muted">—</span>`;
  const k = KIND[a.kind] || { label: a.kind, cls: "" };
  const short = a.order?.direction === "short";
  const text = a.kind === "ENTER" ? `${short ? "Short" : "Buy"} ${a.order.qty}` : a.kind === "WORKING" ? `${short ? "Short" : "Buy"} ${a.order.qty} working` : k.label;
  return `<span class="badge ${k.cls}" title="${esc(a.summary)}">${esc(text)}</span>`;
}

function positions() {
  const ps = desk.broker?.positions;
  if (!ps) return empty(desk.errors.broker || "Loading broker…");
  return table([
    { label: "Symbol", cell: (p) => `<span class="sym">${esc(p.symbol)}</span> <span class="muted small">${p.side === "short" ? "Short" : "Long"}</span>` },
    { label: "Qty", cls: "r", cell: (p) => String(p.qty) },
    { label: "Value", cls: "r", cell: (p) => usd(p.value, 0) },
    { label: "P&L", cls: "r", cell: (p) => `<span class="${tone(p.pl)}">${usd(p.pl, 0)} · ${pct(p.pl_pct, 1)}</span>` },
  ], ps, { href: (p) => `#/t/${p.symbol}`, empty: "No open positions." });
}

function equityChart() {
  if (desk.errors.equity) return `<div class="note">${esc(desk.errors.equity)}</div>`;
  if (!Array.isArray(desk.equity)) return `<div class="chart sm"><div class="chart-msg">Loading…</div></div>`;
  if (desk.equity.length < 2) return `<div class="note">The equity curve appears after the account's second trading day.</div>`;
  return `<div class="chart sm" data-viz="equity" data-key="dash"></div>`;
}

function activity() {
  const log = (desk.auto?.log || []).slice(-10).reverse();
  if (!log.length) return empty(desk.auto ? "Nothing logged yet." : "Loading…");
  return `<ul class="feed">${log.map((l) => `<li><time>${esc(isoTime(l.at))}</time><span>${esc(l.msg)}</span></li>`).join("")}</ul>`;
}

function recentRuns() {
  return table([
    { label: "Symbol", cell: (r) => `<span class="sym">${esc(r.ticker)}</span>` },
    { label: "Trade date", cell: (r) => esc(r.trade_date) },
    { label: "Status", cell: (r) => status(r.status) },
    { label: "Rating", cell: (r) => rating(r.rating) },
    { label: "Run time", cls: "r", cell: (r) => (r.finished ? duration(r.finished - r.created) : "—") },
    { label: "Started", cls: "r", cell: (r) => `<span class="muted">${ago(r.created)}</span>` },
  ], state.runs.slice(0, 8), { href: (r) => `#/runs/${r.id}`, empty: "No runs yet." });
}
