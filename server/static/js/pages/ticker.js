// One symbol: price chart with the latest call's levels, the call itself,
// what today's plan does with it, the position, and every past decision.
import { state } from "../store.js";
import { desk, prices, quotes, lastOf, decisionsFor, planFor, positionFor, closeOn } from "../desk.js";
import { esc, usd, price, pct, tone, levels, money, plain, clip, dateTime, num } from "../format.js";
import { panel, rating, seg, table, kv, empty } from "../ui.js";
import { priceChart } from "../viz/mount.js";
import { outcome } from "../viz/chart.js";
import { KIND, checks } from "./trading.js";
import { chainPanel, riskBadge } from "../components/chain.js";
import { hasChain } from "../desk.js";

export const title = "Symbol";

export function render({ ticker }) {
  const t = ticker.toUpperCase();
  quotes([t]);
  const bars = prices(t);
  const ds = decisionsFor(t);
  const d = ds[0];
  const lv = d ? levels(d.decision) : {};
  // When today's plan trades the name, draw the order it will place.
  const o = planFor(t)?.order;
  const planned = o?.type === "bracket" ? { entry: String(o.entry.price), stop: String(o.stop_loss), tp: String(o.take_profit) } : null;
  const q = lastOf(t);
  const lastBar = Array.isArray(bars) ? bars[bars.length - 1] : null;
  const last = lastBar?.c ?? q.last;
  const prev = Array.isArray(bars) && bars.length > 1 ? bars[bars.length - 2].c : null;
  const chg = prev ? ((last - prev) / prev) * 100 : q.chg;

  const head = `<div class="page-head">
    <div>
      <div class="crumbs"><a href="#/">Dashboard</a> / Symbol</div>
      <div class="quote"><h1>${esc(t)}</h1><span class="px">${price(last)}</span><span class="chg ${tone(chg)}">${pct(chg)}</span>
        ${lastBar ? `<span class="muted small">Close ${esc(lastBar.d)}</span>` : ""}</div>
    </div>
    <div class="right">
      ${d ? `<a class="btn sm" href="#/runs/${esc(d.id)}">Latest run</a>` : ""}
      <button class="btn sm" data-action="open-launch" data-ticker="${esc(t)}">Analyse ${esc(t)}</button>
    </div>
  </div>`;

  const controls = `${seg("range", [["1M", "1M"], ["3M", "3M"], ["6M", "6M"], ["1Y", "1Y"]], state.chartRange)}
    ${seg("mode", [["candle", "Candles"], ["line", "Line"]], state.chartMode)}`;
  const chart = panel("", `<div class="toolbar">${controls}<span class="grow"></span>
      ${planned || d ? `<span class="note">Lines: ${planned ? `planned ${o.direction === "short" ? "short" : "buy"}` : `the ${esc(d.trade_date)} call`} · <span style="color:var(--accent)">entry</span> · <span class="neg">stop</span> · <span class="pos">target</span></span>` : ""}</div>
    ${priceChart({ key: `t:${t}`, ticker: t, range: state.chartRange, mode: state.chartMode, levels: planned || lv, date: d?.trade_date || "", rating: d?.rating || "" })}`);

  return `${head}
    <div class="grid cols-main">
      <div class="stack">
        ${chart}
        ${panel("Decision history", history(t, ds), { flush: true, aside: `${ds.length} decisions` })}
      </div>
      <div class="stack">
        ${panel("Latest call", latest(t, d, lv, bars), { aside: d ? esc(dateTime(d.decided)) : "" })}
        ${panel("Today's plan", planBox(t))}
        ${position(t)}
      </div>
    </div>
    ${hasChain(t) ? `<div class="mt">${chainPanel(t, d)}</div>` : ""}`;
}

function latest(t, d, lv, bars) {
  if (!d) return empty(`No decision on ${t} yet. Use Analyse ${t} to run the agents.`);
  const res = Array.isArray(bars) ? outcome(bars, d.trade_date, lv, d.rating) : null;
  const summary = clip(plain(String(d.decision || "").replace(/\*\*Rating\*\*:[^\n]*/i, "").replace(/\*\*Executive Summary\*\*:?/i, "")), 520);
  return `<div style="display:flex;align-items:baseline;gap:10px">${rating(d.rating)}<span class="muted small">for ${esc(d.trade_date)}</span>${riskBadge(d.chain_risk)}</div>
    <div class="lv">
      <div><span>Entry</span><b>${money(lv.entry)}</b></div>
      <div><span>Stop</span><b class="neg">${money(lv.stop)}</b></div>
      <div><span>Target</span><b class="pos">${money(lv.tp)}</b></div>
      <div><span>Reward : risk</span><b>${lv.rr ? lv.rr.toFixed(2) : "—"}</b></div>
    </div>
    ${res ? `<p class="small"><span class="${res.tone}">${esc(res.text)}</span></p>` : ""}
    <p class="prose small">${esc(summary)}</p>
    <a href="#/runs/${esc(d.id)}">Read the full decision and agent reports</a>`;
}

function planBox(t) {
  if (!desk.plan) return empty(desk.errors.plan || "Loading…");
  const a = planFor(t);
  if (!a) return `<p class="note">Nothing planned for ${esc(t)}: no fresh decision and no position.</p>`;
  const k = KIND[a.kind] || { label: a.kind, cls: "" };
  const o = a.order;
  const order = o?.type === "bracket" ? kv([
    ["Order", `${o.direction === "short" ? "Short" : "Buy"} ${num(o.qty)} at ${price(o.entry.price)} limit`],
    ["Stop / target", `${price(o.stop_loss)} / ${price(o.take_profit)}`],
    ["Risk / value", `${usd(o.risk, 0)} / ${usd(o.value, 0)}`],
    ["Expires", esc(o.entry.time_in_force)],
  ]) : "";
  return `<p><span class="badge ${k.cls}">${esc(k.label)}</span> <span class="small">${esc(a.summary)}</span></p>${order}<div class="mt">${checks(a, true)}</div>`;
}

function position(t) {
  const p = positionFor(t);
  if (!p) return "";
  return panel("Position", kv([
    ["Side", p.side === "short" ? "Short" : "Long"],
    ["Quantity", num(p.qty)],
    ["Average price", price(p.avg)],
    ["Market value", usd(p.value, 0)],
    ["Unrealised P&L", `<span class="${tone(p.pl)}">${usd(p.pl, 0)} (${pct(p.pl_pct)})</span>`],
  ]));
}

function history(t, ds) {
  const last = lastOf(t).last;
  return table([
    { label: "Trade date", cell: (d) => esc(d.trade_date) },
    { label: "Rating", cell: (d) => rating(d.rating) },
    { label: "Close then", cls: "r", cell: (d) => price(closeOn(t, d.trade_date)) },
    { label: "Move since", cls: "r", cell: (d) => moveSince(d, closeOn(t, d.trade_date), last) },
    { label: "Entry", cls: "r", cell: (d) => money(levels(d.decision).entry) },
    { label: "Stop", cls: "r", cell: (d) => money(levels(d.decision).stop) },
    { label: "Target", cls: "r", cell: (d) => money(levels(d.decision).tp) },
  ], ds, { href: (d) => `#/runs/${d.id}`, empty: "No decisions yet." });
}

// Price move since a decision, green when it went the way the call said.
export function moveSince(d, then, now) {
  if (!then || !now) return `<span class="muted">—</span>`;
  const chg = ((now - then) / then) * 100;
  const R = String(d.rating || "").toUpperCase();
  const call = ["BUY", "OVERWEIGHT"].includes(R) ? 1 : ["SELL", "UNDERWEIGHT"].includes(R) ? -1 : 0;
  const cls = call === 0 || Math.abs(chg) < 0.05 ? "" : chg * call > 0 ? "pos" : "neg";
  return `<span class="${cls}" title="${call ? (cls === "pos" ? "Moved with the call" : "Moved against the call") : "No direction called"}">${pct(chg, 1)}</span>`;
}
