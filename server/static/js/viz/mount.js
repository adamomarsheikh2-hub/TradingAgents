// Pages mark where a visual goes with <div data-viz="graph|sphere|candles">.
// After each render this finds them and moves the live canvas in, so a graph
// keeps its layout and a sphere keeps turning while the page re-renders.
import { state, changed } from "../store.js";
import { api } from "../api.js";
import { Graph } from "./graph.js";
import { Sphere } from "./sphere.js";
import { CandleChart } from "./candles.js";
import { buildGraph } from "./graph-data.js";

const live = new Map();
const prices = new Map();   // ticker -> bars | "loading" | {error}

export function pricesFor(ticker) {
  const got = prices.get(ticker);
  if (got === undefined) {
    prices.set(ticker, "loading");
    api.prices(ticker).then((bars) => prices.set(ticker, bars))
      .catch((err) => prices.set(ticker, { error: err.message }))
      .finally(changed);
    return null;
  }
  return Array.isArray(got) ? got : null;
}
export const priceError = (ticker) => prices.get(ticker)?.error || null;

export function mountViz(root, { onPickAgent } = {}) {
  for (const el of root.querySelectorAll("[data-viz]")) {
    const kind = el.dataset.viz, key = `${kind}:${el.dataset.key || ""}`;
    let viz = live.get(key);
    if (!viz) {
      viz = kind === "graph" ? new Graph(el, { onPick: (n) => n.agent && onPickAgent?.(n.agent) })
        : kind === "sphere" ? new Sphere(el) : new CandleChart(el);
      live.set(key, viz);
    } else viz.attach(el);
    if (kind === "graph") viz.setData(buildGraph());
    else if (kind === "sphere") viz.setData({ stats: JSON.parse(el.dataset.stats || "[]") });
    else {
      const bars = pricesFor(el.dataset.ticker);
      viz.empty = priceError(el.dataset.ticker) ? "no price data for this symbol" : "loading prices…";
      viz.setData({ bars: bars || [], decisionDate: el.dataset.date, levels: JSON.parse(el.dataset.levels || "{}"), rating: el.dataset.rating });
    }
  }
}
