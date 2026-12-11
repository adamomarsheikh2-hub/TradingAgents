// Pages mark where a chart goes with <div class="chart" data-viz="price|equity">.
// After each render this moves the live canvas into it, so hover state and
// size survive a re-render, then hands it the data.
import { desk, prices } from "../desk.js";
import { PriceChart } from "./chart.js";
import { pnlDays } from "../pages/pnl.js";

const live = new Map();
export const RANGES = { "1M": 22, "3M": 64, "6M": 128, "1Y": 252 };

export function mountViz(root) {
  for (const el of root.querySelectorAll("[data-viz]")) {
    const key = `${el.dataset.viz}:${el.dataset.key || ""}`;
    let chart = live.get(key);
    if (!chart) { chart = new PriceChart(el); live.set(key, chart); } else chart.attach(el);
    if (el.dataset.viz === "pnl") {
      chart.setData(pnlDays(), { mode: "line", money: true });
      continue;
    }
    if (el.dataset.viz === "equity") {
      const s = Array.isArray(desk.equity) ? desk.equity.map((p) => ({ d: p.d, c: p.equity })) : [];
      chart.setData(s, { mode: "line", money: true });
      continue;
    }
    const bars = prices(el.dataset.ticker);
    const all = Array.isArray(bars) ? bars.filter((b) => b.c != null) : [];
    let shown = all.slice(-(RANGES[el.dataset.range] || 128));
    // Keep the decision day in view even on a short range.
    const d = el.dataset.date;
    if (d && shown.length && shown[0].d > d) {
      const i = all.findIndex((b) => b.d >= d);
      if (i >= 0) shown = all.slice(Math.max(0, i - 10));
    }
    chart.setData(shown, { mode: el.dataset.mode, levels: JSON.parse(el.dataset.levels || "{}"), decision: d, rating: el.dataset.rating });
  }
}

// The text to show over an empty price chart, or "" once it has data.
export function chartMessage(ticker) {
  const got = desk.prices[ticker];
  if (got === undefined || got === "loading") return "Loading prices…";
  if (!Array.isArray(got)) return "No price data for this symbol.";
  return got.length < 2 ? "Not enough price history." : "";
}

const attr = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "&#39;").replace(/</g, "&lt;");
// The markup for a price chart; the canvas is moved in by mountViz.
export function priceChart({ key, ticker, range = "6M", mode = "candle", levels = {}, date = "", rating = "", cls = "" }) {
  const msg = chartMessage(ticker);
  return `<div class="chart ${cls}" data-viz="price" data-key="${attr(key)}" data-ticker="${attr(ticker)}" data-range="${attr(range)}"
    data-mode="${attr(mode)}" data-levels='${attr(JSON.stringify(levels))}' data-date="${attr(date)}" data-rating="${attr(rating)}">
    ${msg ? `<div class="chart-msg">${attr(msg)}</div>` : ""}</div>`;
}
