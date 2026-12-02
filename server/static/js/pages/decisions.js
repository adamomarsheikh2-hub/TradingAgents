// Decisions: every final call, filterable, with its levels and how the price
// has moved since (green when it moved the way the call said).
import { state } from "../store.js";
import { quotes, lastOf, closeOn } from "../desk.js";
import { esc, levels, money, dateTime } from "../format.js";
import { panel, pageHead, rating, ratingTone, seg, table, mix } from "../ui.js";
import { moveSince } from "./ticker.js";
import { riskBadge } from "../components/chain.js";

export const title = "Decisions";

const SIDE = { all: () => true, bull: (t) => t === "pos", bear: (t) => t === "neg", flat: (t) => t === "flat" };

export function render() {
  const all = state.decisions;
  quotes([...new Set(all.map((d) => String(d.ticker).toUpperCase()))]);
  const f = state.decisionFilter;
  const q = f.q.trim().toUpperCase();
  const rows = all.filter((d) => SIDE[f.side](ratingTone(d.rating)) && (!q || String(d.ticker).toUpperCase().includes(q)))
    .map((d) => ({ ...d, T: String(d.ticker).toUpperCase(), lv: levels(d.decision) }));
  const n = (t) => all.filter((d) => ratingTone(d.rating) === t).length;

  const toolbar = `<div class="toolbar">
    ${seg("decision-side", [["all", "All"], ["bull", "Bullish"], ["bear", "Bearish"], ["flat", "Neutral"]], f.side)}
    <input class="input" id="decision-q" data-input="decision-q" placeholder="Filter by symbol" value="${esc(f.q)}" style="width:180px">
    <span class="grow"></span><span class="note">${rows.length} of ${all.length}</span>
  </div>`;

  return `${pageHead("Decisions", "Every final call from the Portfolio Manager, newest first.")}
    ${panel("Rating mix", mix([
      { label: "Bullish", value: n("pos"), color: "var(--pos)" },
      { label: "Neutral", value: n("flat"), color: "var(--muted)" },
      { label: "Bearish", value: n("neg"), color: "var(--neg)" },
    ]))}
    <div class="mt">${toolbar}</div>
    ${panel("", table([
      { label: "Decided", cell: (r) => `<span class="muted">${dateTime(r.decided)}</span>` },
      { label: "Symbol", cell: (r) => `<span class="sym">${esc(r.T)}</span>` },
      { label: "Trade date", cell: (r) => esc(r.trade_date) },
      { label: "Rating", cell: (r) => rating(r.rating) },
      { label: "Entry", cls: "r", cell: (r) => money(r.lv.entry) },
      { label: "Stop", cls: "r", cell: (r) => money(r.lv.stop) },
      { label: "Target", cls: "r", cell: (r) => money(r.lv.tp) },
      { label: "R:R", cls: "r", cell: (r) => (r.lv.rr ? r.lv.rr.toFixed(2) : "—") },
      { label: "Chain risk", cell: (r) => riskBadge(r.chain_risk) || `<span class="muted">—</span>` },
      { label: "Move since", cls: "r", cell: (r) => moveSince(r, closeOn(r.T, r.trade_date), lastOf(r.T).last) },
    ], rows, { href: (r) => `#/runs/${r.id}`, empty: "No decisions match." }), { flush: true })}
    <p class="note mt">Levels are read from the decision text; "—" means it did not state one. Move since compares the trade-date close with the latest close. Research output, not financial advice.</p>`;
}
