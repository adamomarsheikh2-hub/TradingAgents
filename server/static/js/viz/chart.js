// One price chart for the whole site: candles or a line, a quiet grid, volume,
// the decision's entry / stop / target as thin lines, and a crosshair whose
// readout sits in the top-left corner. Colours come from the theme tokens.
import { makeCanvas, css } from "./canvas.js";
import { mid } from "../format.js";

const FONT = '11px -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif';
const fmt = (v) => (v == null ? "—" : v >= 1000 ? v.toLocaleString("en-US", { maximumFractionDigits: 0 }) : v.toFixed(2));

export class PriceChart {
  constructor(host) {
    this.bars = []; this.opts = {}; this.hover = null;
    this.view = makeCanvas(host, () => this.draw());
    const c = this.view.canvas;
    c.addEventListener("pointermove", (e) => { const r = c.getBoundingClientRect(); this.hover = { x: e.clientX - r.left, y: e.clientY - r.top }; this.draw(); });
    c.addEventListener("pointerleave", () => { this.hover = null; this.draw(); });
  }
  attach(host) { host.appendChild(this.view.canvas); this.draw(); }

  // bars [{d, o?, h?, l?, c, v?}]; opts {mode: candle|line, levels, decision, rating, money}
  setData(bars, opts = {}) { this.bars = bars || []; this.opts = opts; this.draw(); }

  draw() {
    const { ctx, w, h } = this.view;
    if (!w) return;
    ctx.clearRect(0, 0, w, h);
    const bars = this.bars;
    if (bars.length < 2) return;
    const T = { grid: css("--chart-grid"), vol: css("--chart-vol"), text: css("--muted"), text2: css("--text-2"), fg: css("--text"),
      pos: css("--pos"), neg: css("--neg"), accent: css("--accent"), surface: css("--surface"), border: css("--border-strong") };
    const candle = this.opts.mode !== "line" && bars[0].o != null;
    const hasVol = bars.some((b) => b.v);
    const padL = 6, padR = 62, padT = 26, padB = 22, volH = hasVol ? Math.min(60, h * 0.16) : 0;
    const plotW = w - padL - padR, priceH = h - padT - padB - volH - (hasVol ? 6 : 0);
    const step = plotW / bars.length, bw = Math.max(1, Math.min(9, step * 0.64));
    const X = (i) => padL + (i + 0.5) * step;

    const lv = this.opts.levels || {};
    const levels = [["target", mid(lv.tp), T.pos], ["entry", mid(lv.entry), T.accent], ["stop", mid(lv.stop), T.neg]].filter(([, v]) => v);
    let lo = Math.min(...bars.map((b) => (candle ? b.l : b.c))), hi = Math.max(...bars.map((b) => (candle ? b.h : b.c)));
    for (const [, v] of levels) { if (v > lo * 0.7 && v < hi * 1.3) { lo = Math.min(lo, v); hi = Math.max(hi, v); } }
    const pad = (hi - lo) * 0.06 || hi * 0.01; lo -= pad; hi += pad;
    const Y = (p) => padT + (1 - (p - lo) / (hi - lo)) * priceH;

    // Grid: horizontal price lines with labels on the right axis.
    ctx.font = FONT; ctx.lineWidth = 1;
    const ticks = niceTicks(lo, hi, Math.max(3, Math.floor(priceH / 38)));
    for (const p of ticks) {
      const y = Math.round(Y(p)) + 0.5;
      ctx.strokeStyle = T.grid; ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
      ctx.fillStyle = T.text; ctx.textAlign = "left"; ctx.fillText(fmt(p), w - padR + 8, y + 4);
    }
    // Dates along the bottom, at month starts when the range allows.
    ctx.textAlign = "center"; ctx.fillStyle = T.text;
    const every = Math.max(1, Math.ceil(bars.length / Math.max(2, Math.floor(plotW / 90))));
    let lastLabel = -1e9;
    bars.forEach((b, i) => {
      const monthStart = i > 0 && b.d.slice(5, 7) !== bars[i - 1].d.slice(5, 7);
      if ((bars.length > 70 ? monthStart : i % every === 0) && X(i) - lastLabel > 60) {
        const x = Math.round(X(i)) + 0.5;
        ctx.strokeStyle = T.grid; ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + priceH); ctx.stroke();
        ctx.fillText(label(b.d, bars.length > 70), x, h - 6); lastLabel = X(i);
      }
    });

    // Volume.
    if (hasVol) {
      const vmax = Math.max(...bars.map((b) => b.v || 0)) || 1, base = h - padB;
      ctx.fillStyle = T.vol;
      bars.forEach((b, i) => { const vh = ((b.v || 0) / vmax) * volH; ctx.fillRect(X(i) - bw / 2, base - vh, bw, vh); });
    }

    // Price.
    if (candle) {
      bars.forEach((b, i) => {
        const col = b.c >= b.o ? T.pos : T.neg, x = Math.round(X(i)) + 0.5;
        ctx.strokeStyle = col; ctx.fillStyle = col;
        ctx.beginPath(); ctx.moveTo(x, Y(b.h)); ctx.lineTo(x, Y(b.l)); ctx.stroke();
        const y0 = Y(Math.max(b.o, b.c)), y1 = Y(Math.min(b.o, b.c));
        ctx.fillRect(x - bw / 2, y0, bw, Math.max(1, y1 - y0));
      });
    } else {
      ctx.strokeStyle = bars[bars.length - 1].c >= bars[0].c ? T.pos : T.neg; ctx.lineWidth = 1.5; ctx.lineJoin = "round";
      ctx.beginPath(); bars.forEach((b, i) => ctx.lineTo(X(i), Y(b.c))); ctx.stroke(); ctx.lineWidth = 1;
    }

    // Decision day: a dotted vertical rule with a small label.
    const di = this.opts.decision ? bars.findIndex((b) => b.d >= this.opts.decision) : -1;
    if (di >= 0) {
      const x = Math.round(X(di)) + 0.5;
      ctx.strokeStyle = T.text; ctx.setLineDash([2, 3]);
      ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + priceH); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = T.text2; ctx.textAlign = x > w - padR - 80 ? "right" : "left";
      ctx.fillText(`${this.opts.rating ? cap(this.opts.rating) + " · " : ""}${this.opts.decision.slice(5)}`, x + (ctx.textAlign === "right" ? -5 : 5), padT + 12);
    }

    // Levels: thin dashed lines, value tags on the axis.
    for (const [name, v, col] of levels) {
      if (v < lo || v > hi) continue;
      const y = Math.round(Y(v)) + 0.5;
      ctx.strokeStyle = col; ctx.globalAlpha = 0.85; ctx.setLineDash([5, 4]);
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
      tag(ctx, w - padR + 2, y, padR - 4, fmt(v), col, T.surface);
      ctx.fillStyle = col; ctx.textAlign = "right"; ctx.fillText(name, w - padR - 6, y - 4);
    }

    // Last price tag.
    const last = bars[bars.length - 1];
    tag(ctx, w - padR + 2, Math.round(Y(last.c)) + 0.5, padR - 4, fmt(last.c), T.fg, T.surface);

    // Crosshair and readout.
    let i = bars.length - 1;
    if (this.hover && this.hover.x < w - padR) {
      i = Math.max(0, Math.min(bars.length - 1, Math.floor((this.hover.x - padL) / step)));
      const x = Math.round(X(i)) + 0.5;
      ctx.strokeStyle = T.border; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, h - padB); ctx.stroke();
      if (this.hover.y > padT && this.hover.y < padT + priceH) {
        const y = Math.round(this.hover.y) + 0.5;
        ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
        ctx.setLineDash([]);
        tag(ctx, w - padR + 2, y, padR - 4, fmt(lo + (1 - (y - padT) / priceH) * (hi - lo)), T.text2, T.surface);
      }
      ctx.setLineDash([]);
    }
    const b = bars[i], prev = bars[i - 1];
    const chg = prev ? ((b.c - prev.c) / prev.c) * 100 : null;
    const money = this.opts.money ? "$" : "";
    const parts = candle
      ? [[b.d, T.text2], [`O ${fmt(b.o)}`, T.fg], [`H ${fmt(b.h)}`, T.fg], [`L ${fmt(b.l)}`, T.fg], [`C ${fmt(b.c)}`, T.fg]]
      : [[b.d, T.text2], [`${money}${fmt(b.c)}`, T.fg]];
    if (chg != null) parts.push([`${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%`, chg >= 0 ? T.pos : T.neg]);
    if (b.v && candle) parts.push([`Vol ${compactVol(b.v)}`, T.text2]);
    ctx.textAlign = "left"; ctx.font = FONT;
    let x = padL + 2;
    for (const [t, col] of parts) { ctx.fillStyle = col; ctx.fillText(t, x, 15); x += ctx.measureText(t).width + 12; }
  }
}

function tag(ctx, x, y, width, text, col, bg) {
  ctx.fillStyle = col; ctx.fillRect(x, y - 9, width, 18);
  ctx.fillStyle = bg; ctx.textAlign = "left"; ctx.fillText(text, x + 6, y + 4);
}

function niceTicks(lo, hi, n) {
  const raw = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || raw;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) out.push(+v.toFixed(6));
  return out;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const label = (d, monthly) => (monthly ? `${MONTHS[+d.slice(5, 7) - 1]}${d.slice(5, 7) === "01" ? " " + d.slice(0, 4) : ""}` : `${MONTHS[+d.slice(5, 7) - 1]} ${+d.slice(8, 10)}`);
const cap = (s) => String(s)[0].toUpperCase() + String(s).slice(1).toLowerCase();
const compactVol = (v) => (v >= 1e9 ? (v / 1e9).toFixed(2) + "B" : v >= 1e6 ? (v / 1e6).toFixed(1) + "M" : v >= 1e3 ? (v / 1e3).toFixed(0) + "K" : String(v));

// After a decision: did the stop or the target trade first? Direction-aware.
export function outcome(bars, decisionDate, levels, rating) {
  const i = bars.findIndex((b) => b.d > decisionDate);
  if (i < 0) return null;
  const short = ["SELL", "UNDERWEIGHT"].includes(String(rating).toUpperCase());
  const stop = mid(levels.stop), tp = mid(levels.tp);
  const shortLevels = short && stop && tp && stop > tp;
  for (const b of bars.slice(i)) {
    const hitStop = stop && (shortLevels ? b.h >= stop : b.l <= stop);
    const hitTp = tp && (shortLevels ? b.l <= tp : b.h >= tp);
    if (hitStop && hitTp) return { text: `Stop and target both traded on ${b.d}`, tone: "warn" };
    if (hitStop) return { text: `Stop ${stop} traded on ${b.d}`, tone: "neg" };
    if (hitTp) return { text: `Target ${tp} traded on ${b.d}`, tone: "pos" };
  }
  const ref = bars[i - 1]?.c, last = bars[bars.length - 1];
  if (!ref) return null;
  const chg = ((last.c - ref) / ref) * 100;
  const right = short ? chg < 0 : ["BUY", "OVERWEIGHT"].includes(String(rating).toUpperCase()) ? chg > 0 : null;
  return { text: `${chg >= 0 ? "+" : ""}${chg.toFixed(1)}% since the decision close`, tone: right == null ? "" : right ? "pos" : "neg" };
}
