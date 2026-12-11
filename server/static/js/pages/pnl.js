// P&L: how the paper account is doing. Headline numbers, the equity curve,
// daily P&L as bars and as a calendar, trading statistics, long vs short,
// P&L by ticker, and every trade rebuilt from the broker's fills.
import { state, changed } from "../store.js";
import { api } from "../api.js";
import { esc, usd, price, pct, tone, num } from "../format.js";
import { panel, pageHead, stats, table, kv, seg, empty } from "../ui.js";

export const title = "P&L";

let data = null, error = null, loading = false, loadedAt = 0;

function load() {
  if (loading) return;
  loading = true;
  api.pnl().then((d) => { data = d; error = null; loadedAt = Date.now(); })
    .catch((e) => { error = e.message; })
    .finally(() => { loading = false; changed(); });
}
setInterval(() => { if (location.hash === "#/pnl" && Date.now() - loadedAt > 120_000) load(); }, 30_000);

const signed = (v, d = 0) => (v == null ? "—" : `${v > 0 ? "+" : v < 0 ? "-" : ""}${usd(Math.abs(v), d)}`);
const money = (v, d = 0) => `<span class="${tone(v)}">${signed(v, d)}</span>`;

export function render() {
  if (!data && !error) { load(); return pageHead("P&L") + `<div class="loading">Reading fills and equity from the broker…</div>`; }
  if (error) return pageHead("P&L") + `<div class="alert">${esc(error)}</div>`;
  if (!data.available) return pageHead("P&L") + empty(data.detail || "No P&L available.");
  const s = data.stats, days = data.days || [];
  const today = days[days.length - 1];
  const since = days[0]?.d;
  const bench = s.benchmark;

  return `${pageHead("P&L", `Paper account${since ? ` since ${esc(since)}` : ""} · trades rebuilt from Alpaca fills`,
      `<button class="btn sm" data-action="pnl-refresh">Refresh</button>`)}
    ${stats([
      { k: "Total P&L", v: money(s.total_pnl), s: s.return_pct != null ? `${pct(s.return_pct)} on ${usd(s.start_equity, 0)}` : "" },
      { k: "Today", v: today ? money(today.pnl) : "—", s: today ? `${pct(today.pct)} · ${esc(today.d)}` : "" },
      { k: "Realised", v: money(s.realized), s: `${s.closed_trades} closed trade${s.closed_trades === 1 ? "" : "s"}` },
      { k: "Unrealised", v: money(s.unrealized), s: `${s.open_trades} open` },
      { k: "vs S&P 500", v: bench ? `<span class="${tone((s.return_pct ?? 0) - bench.return_pct)}">${pct((s.return_pct ?? 0) - bench.return_pct)}</span>` : "—",
        s: bench ? `SPY ${pct(bench.return_pct)} same days` : "" },
      { k: "Max drawdown", v: s.max_drawdown ? `<span class="neg">-${usd(s.max_drawdown, 0)}</span>` : "$0", s: `${pct(-s.max_drawdown_pct)} from peak` },
      { k: "Sharpe", v: s.sharpe ?? "—", s: s.volatility_pct != null ? `vol ${s.volatility_pct}% a year` : "needs more days" },
    ])}
    ${panel("Equity", days.length > 1 ? `<div class="chart sm" data-viz="pnl" data-key="equity"></div>` : empty("The curve starts after the second trading day."),
      { aside: bench ? `S&amp;P 500 over the same days: ${pct(bench.return_pct)}` : "" })}
    <div class="grid cols-main mt">
      ${panel("Daily P&L", bars(days), { aside: `${s.up_days} up · ${s.down_days} down` })}
      ${panel("Calendar", calendar(days))}
    </div>
    <div class="grid cols-main mt">
      ${panel("Statistics", statistics(s))}
      <div class="stack">
        ${panel("Long vs short", sides(s), { flush: true })}
        ${panel("By ticker", byTicker(s), { flush: true })}
      </div>
    </div>
    <div class="mt">${panel("Trades", trades(data.trades), { flush: true, aside: seg("pnl-filter", [["all", "All"], ["open", "Open"], ["closed", "Closed"]], state.pnlFilter || "all") })}</div>
    <p class="note mt">A trade runs from the first fill that opens a position to the fill that brings it back to zero; adds and partial covers belong to it. Unrealised P&L uses the last price. Paper trading, not financial advice.</p>`;
}

// Daily P&L as bars around a zero line (SVG, so it is crisp and themed).
function bars(days) {
  const rows = days.slice(1);
  if (!rows.length) return empty("Bars appear after the first full trading day.");
  const max = Math.max(1, ...rows.map((d) => Math.abs(d.pnl)));
  const w = 12, h = 140, mid = h / 2;
  const rects = rows.map((d, i) => {
    const bh = Math.max(1, (Math.abs(d.pnl) / max) * (mid - 4));
    const y = d.pnl >= 0 ? mid - bh : mid;
    return `<rect x="${i * w + 2}" y="${y.toFixed(1)}" width="${w - 4}" height="${bh.toFixed(1)}" fill="var(--${d.pnl >= 0 ? "pos" : "neg"})"><title>${esc(d.d)}: ${signed(d.pnl)} (${pct(d.pct)})</title></rect>`;
  }).join("");
  const label = (i) => esc(rows[i].d.slice(5));
  return `<div class="pnl-bars">
      <div class="pnl-axis"><span>${signed(max)}</span><span>$0</span><span>${signed(-max)}</span></div>
      <svg viewBox="0 0 ${rows.length * w} ${h}" preserveAspectRatio="none" role="img" aria-label="Daily P&L">
        <line x1="0" x2="${rows.length * w}" y1="${mid}" y2="${mid}" stroke="var(--border-strong)" stroke-width="1" vector-effect="non-scaling-stroke"/>${rects}
      </svg>
    </div>
    <div class="pnl-dates"><span>${label(0)}</span>${rows.length > 2 ? `<span>${label(Math.floor(rows.length / 2))}</span>` : ""}<span>${label(rows.length - 1)}</span></div>`;
}

// A month grid of trading days (Mon–Fri), shaded by the day's P&L.
function calendar(days) {
  const rows = days.slice(1);
  if (!rows.length) return empty("No trading days yet.");
  const max = Math.max(1, ...rows.map((d) => Math.abs(d.pnl)));
  const months = {};
  rows.forEach((d) => { (months[d.d.slice(0, 7)] ||= []).push(d); });
  const NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return Object.entries(months).slice(-2).reverse().map(([ym, list]) => {
    const [y, m] = ym.split("-").map(Number);
    const byDay = Object.fromEntries(list.map((d) => [Number(d.d.slice(8)), d]));
    const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();          // 0 Sun … 6 Sat
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const cells = [];
    let col = first === 0 || first === 6 ? 0 : first - 1;
    for (let i = 0; i < col; i++) cells.push(`<div class="cal-cell blank"></div>`);
    for (let day = 1; day <= lastDay; day++) {
      const wd = new Date(Date.UTC(y, m - 1, day)).getUTCDay();
      if (wd === 0 || wd === 6) continue;
      const d = byDay[day];
      const moved = d && Math.abs(d.pnl) >= 1;
      const shade = moved ? Math.round(10 + (Math.abs(d.pnl) / max) * 45) : 0;
      const bg = moved ? `background:color-mix(in srgb, var(--${d.pnl >= 0 ? "pos" : "neg"}) ${shade}%, transparent)` : "";
      cells.push(`<div class="cal-cell${d ? "" : " empty"}" style="${bg}" title="${d ? `${esc(d.d)}: ${signed(d.pnl)} (${pct(d.pct)})` : ""}">
        <span class="cal-d">${day}</span>${d ? `<span class="cal-v">${signed(d.pnl)}</span>` : ""}</div>`);
    }
    const total = list.reduce((n, d) => n + d.pnl, 0);
    return `<div class="cal"><div class="cal-head"><b>${NAMES[m - 1]} ${y}</b><span class="${tone(total)}">${signed(total)}</span></div>
      <div class="cal-grid">${["Mon", "Tue", "Wed", "Thu", "Fri"].map((x) => `<div class="cal-wd">${x}</div>`).join("")}${cells.join("")}</div></div>`;
  }).join("");
}

function statistics(s) {
  const day = (d) => (d ? `${money(d.pnl)} <span class="muted">${esc(d.d)}</span>` : "—");
  return kv([
    ["Win rate", s.win_rate != null ? `${s.win_rate}% (${s.wins} won, ${s.losses} lost)` : "No closed trades yet"],
    ["Average win", s.avg_win != null ? money(s.avg_win) : "—"],
    ["Average loss", s.avg_loss != null ? money(s.avg_loss) : "—"],
    ["Largest win", s.largest_win != null ? money(s.largest_win) : "—"],
    ["Largest loss", s.largest_loss != null ? money(s.largest_loss) : "—"],
    ["Profit factor", s.profit_factor ?? "—"],
    ["Expectancy", s.expectancy != null ? `${money(s.expectancy)} a trade` : "—"],
    ["Average R", s.avg_r != null ? `${s.avg_r}R` : "—"],
    ["Average hold", s.avg_days != null ? `${s.avg_days} day${s.avg_days === 1 ? "" : "s"}` : "—"],
    ["Best day", day(s.best_day)],
    ["Worst day", day(s.worst_day)],
    ["Up / down days", `${s.up_days} / ${s.down_days}`],
    ["Sortino", s.sortino ?? "—"],
    ["Volatility", s.volatility_pct != null ? `${s.volatility_pct}% a year` : "—"],
    ["Current drawdown", s.current_drawdown_pct != null ? pct(-s.current_drawdown_pct) : "—"],
    ["Exposure now", data.exposure ? `${usd(data.exposure.gross, 0)} gross, ${signed(data.exposure.net)} net` : "—"],
  ], "cols-2");
}

function sides(s) {
  return table([
    { label: "Side", cell: (r) => r.label },
    { label: "Trades", cls: "r", cell: (r) => num(r.trades) },
    { label: "Win rate", cls: "r", cell: (r) => (r.win_rate != null ? `${r.win_rate}%` : "—") },
    { label: "P&L", cls: "r", cell: (r) => money(r.pnl) },
  ], [{ label: "Long", ...s.long }, { label: "Short", ...s.short }]);
}

function byTicker(s) {
  return table([
    { label: "Symbol", cell: (r) => `<span class="sym">${esc(r.symbol)}</span>` },
    { label: "Trades", cls: "r", cell: (r) => num(r.trades) },
    { label: "Realised", cls: "r", cell: (r) => money(r.realized) },
    { label: "Unrealised", cls: "r", cell: (r) => money(r.unrealized) },
    { label: "Total", cls: "r", cell: (r) => money(r.pnl) },
  ], s.by_symbol, { href: (r) => `#/t/${r.symbol}`, empty: "No trades yet." });
}

function trades(list) {
  const f = state.pnlFilter || "all";
  const rows = list.filter((t) => f === "all" || t.status === f);
  const when = (ts) => (ts ? esc(String(ts).slice(0, 10)) : "—");
  return table([
    { label: "Symbol", cell: (t) => `<span class="sym">${esc(t.symbol)}</span>` },
    { label: "Side", cell: (t) => (t.side === "short" ? "Short" : "Long") },
    { label: "Status", cell: (t) => (t.status === "open" ? `<span class="badge info">Open</span>` : `<span class="badge">Closed</span>`) },
    { label: "Opened", cell: (t) => when(t.opened) },
    { label: "Closed", cell: (t) => when(t.closed) },
    { label: "Days", cls: "r", cell: (t) => num(t.days) },
    { label: "Qty", cls: "r", cell: (t) => (t.status === "open" && t.open_qty !== t.qty ? `${num(t.open_qty)} / ${num(t.qty)}` : num(t.qty)) },
    { label: "Entry", cls: "r", cell: (t) => price(t.entry) },
    { label: "Exit / last", cls: "r", cell: (t) => (t.status === "closed" ? price(t.exit) : `${price(t.last)}${t.exit ? ` <span class="muted">(part ${price(t.exit)})</span>` : ""}`) },
    { label: "P&L", cls: "r", cell: (t) => money(t.pnl) },
    { label: "P&L %", cls: "r", cell: (t) => `<span class="${tone(t.pnl_pct)}">${pct(t.pnl_pct)}</span>` },
    { label: "R", cls: "r", cell: (t) => (t.r != null ? `<span class="${tone(t.r)}">${t.r > 0 ? "+" : ""}${t.r}R</span>` : "—") },
  ], rows, { href: (t) => `#/t/${t.symbol}`, empty: "No trades match." });
}

export function onAction(name, el) {
  if (name === "pnl-refresh") { data = null; load(); }
  if (name === "pnl-filter") state.pnlFilter = el.dataset.value;
}

export const pnlDays = () => (data?.days || []).map((d) => ({ d: d.d, c: d.equity }));
