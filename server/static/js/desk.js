// Trading-side data the pages share: the plan, the broker, the autopilot,
// account equity history, recent closes per ticker, and full price history.
// Each is fetched once and refreshed on a timer; pages read it synchronously.
import { api } from "./api.js";
import { state, changed } from "./store.js";

export const desk = { plan: null, broker: null, auto: null, equity: null, quotes: {}, prices: {}, chains: {}, chainList: null, errors: {} };

const SOURCES = { plan: api.plan, broker: api.broker, auto: api.autopilot, equity: api.equity, chainList: api.chains };
const busy = new Set();

export function refresh(keys = Object.keys(SOURCES)) {
  for (const k of keys) {
    if (busy.has(k)) continue;
    busy.add(k);
    SOURCES[k]().then((v) => { desk[k] = v; delete desk.errors[k]; })
      .catch((e) => { desk.errors[k] = e.message; })
      .finally(() => { busy.delete(k); changed(); });
  }
}

// Recent daily closes for the sparklines and day change, fetched in one batch.
const quoting = new Set();
export function quotes(tickers) {
  const missing = tickers.filter((t) => !(t in desk.quotes) && !quoting.has(t));
  if (missing.length) {
    missing.forEach((t) => quoting.add(t));
    api.quotes(missing).then((q) => Object.assign(desk.quotes, q))
      .catch(() => missing.forEach((t) => { desk.quotes[t] = []; }))
      .finally(() => { missing.forEach((t) => quoting.delete(t)); changed(); });
  }
  return desk.quotes;
}

// Full daily OHLCV for one ticker's chart.
export function prices(ticker) {
  const got = desk.prices[ticker];
  if (got === undefined) {
    desk.prices[ticker] = "loading";
    api.prices(ticker).then((bars) => { desk.prices[ticker] = bars; })
      .catch((e) => { desk.prices[ticker] = { error: e.message }; })
      .finally(changed);
    return null;
  }
  return got;
}

// A ticker's supply-chain brief: undefined until asked, "loading", the brief, or {error}.
export function chain(ticker) {
  const got = desk.chains[ticker];
  if (got === undefined) {
    desk.chains[ticker] = "loading";
    api.chain(ticker).then((b) => { desk.chains[ticker] = b; })
      .catch((e) => { desk.chains[ticker] = { error: e.message }; })
      .finally(changed);
    return null;
  }
  return got;
}
export const hasChain = (t) => !!desk.chainList?.chains?.[t];

// Last close and day change from a quote series.
export function lastOf(ticker) {
  const q = desk.quotes[ticker];
  if (!q || q.length < 2) return { last: desk.plan?.prices?.[ticker] ?? null, chg: null, series: q || [] };
  const last = q[q.length - 1].c, prev = q[q.length - 2].c;
  return { last, chg: ((last - prev) / prev) * 100, series: q };
}

// Every ticker the desk cares about: watchlist, held, decided on.
export function universe() {
  const set = new Set([...(desk.plan?.policy?.watchlist || [])]);
  (desk.broker?.positions || []).forEach((p) => set.add(p.symbol));
  state.decisions.forEach((d) => set.add(String(d.ticker).toUpperCase()));
  return [...set];
}

export const latestDecision = (t) => state.decisions.find((d) => String(d.ticker).toUpperCase() === t) || null;
export const decisionsFor = (t) => state.decisions.filter((d) => String(d.ticker).toUpperCase() === t);
export const planFor = (t) => desk.plan?.actions?.find((a) => a.ticker === t) || null;
export const positionFor = (t) => desk.broker?.positions?.find((p) => p.symbol === t) || null;

// The close on or before a date, from whatever series is loaded.
export function closeOn(ticker, day) {
  const bars = Array.isArray(desk.prices[ticker]) ? desk.prices[ticker] : desk.quotes[ticker];
  if (!bars?.length) return null;
  let hit = null;
  for (const b of bars) { if (b.d <= day) hit = b.c; else break; }
  return hit;
}

refresh();
setInterval(() => refresh(["broker", "auto"]), 60_000);
setInterval(() => refresh(["plan", "equity"]), 5 * 60_000);
