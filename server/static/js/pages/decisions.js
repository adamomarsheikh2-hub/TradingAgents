// Decisions: every final call with its levels, newest first.
import { state } from "../store.js";
import { RATINGS, RATING_TONE } from "../catalog.js";
import { esc, levels, money, dateTime, num } from "../format.js";
import { panel, kpi, rating, table, bars } from "../ui.js";

export const title = "Decisions";

export function render() {
  const rows = state.decisions.map((d) => ({ ...d, lv: levels(d.decision) }));
  const bullish = rows.filter((r) => ["BUY", "OVERWEIGHT"].includes(String(r.rating).toUpperCase())).length;
  const bearish = rows.filter((r) => ["SELL", "UNDERWEIGHT"].includes(String(r.rating).toUpperCase())).length;
  const rrs = rows.map((r) => r.lv.rr).filter(Boolean);
  const avgRR = rrs.length ? rrs.reduce((a, b) => a + b, 0) / rrs.length : null;

  const counts = Object.fromEntries(RATINGS.map((r) => [r, 0]));
  rows.forEach((r) => { const R = String(r.rating || "").toUpperCase(); if (R in counts) counts[R] += 1; });

  return `<div class="kpis">
      ${kpi("Decisions", num(rows.length))}
      ${kpi("Bullish", num(bullish), "Buy / Overweight", "c-pos")}
      ${kpi("Bearish", num(bearish), "Sell / Underweight", "c-neg")}
      ${kpi("Neutral", num(rows.length - bullish - bearish), "Hold / Review", "c-warn")}
      ${kpi("Avg reward : risk", avgRR ? avgRR.toFixed(2) : "—", `${rrs.length} with full levels`)}
    </div>
    <div class="cols-2-1">
      ${panel("Decision book", table([
        { label: "Decided", cell: (r) => `<span class="muted">${dateTime(r.decided)}</span>` },
        { label: "Ticker", cell: (r) => `<b class="mono">${esc(r.ticker)}</b>` },
        { label: "Trade date", cell: (r) => `<span class="mono">${esc(r.trade_date)}</span>` },
        { label: "Rating", cell: (r) => rating(r.rating) },
        { label: "Entry", cls: "num", cell: (r) => `<span class="c-entry">${money(r.lv.entry)}</span>` },
        { label: "Stop", cls: "num", cell: (r) => `<span class="c-stop">${money(r.lv.stop)}</span>` },
        { label: "Take profit", cls: "num", cell: (r) => `<span class="c-tp">${money(r.lv.tp)}</span>` },
        { label: "R:R", cls: "num", cell: (r) => (r.lv.rr ? r.lv.rr.toFixed(2) : "—") },
      ], rows, { href: (r) => `#/runs/${r.id}`, empty: "No decisions yet." }), { flush: true })}
      ${panel("Rating mix", bars(RATINGS.map((r) => ({ label: r, value: counts[r], tone: RATING_TONE[r] }))))}
    </div>
    <p class="muted small">Levels are read from the Portfolio Manager's text; "—" means the decision did not state one. Research output, not financial advice.</p>`;
}
