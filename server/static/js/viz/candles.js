// Candlestick chart with the decision drawn on it: the decision date, entry,
// stop and take-profit lines, and a volatility cone (±1σ / ±2σ from the
// 20-day realised volatility) projected forward from the decision.
import { makeCanvas, alpha } from "./canvas.js";

const C = { up: "#3ddc97", down: "#ff5c6c", entry: "#38bdf8", stop: "#ff5c6c", tp: "#3ddc97", grid: "rgba(127,150,180,0.09)", text: "#7d8a9c" };
const mid = (v) => { if (!v) return null; const p = String(v).split("–").map(Number); return p.length === 2 ? (p[0] + p[1]) / 2 : p[0]; };

export class CandleChart {
  constructor(host) {
    this.bars = []; this.levels = {}; this.decision = null; this.hoverX = null;
    this.view = makeCanvas(host, () => this.draw());
    const c = this.view.canvas;
    c.addEventListener("pointermove", (e) => { this.hoverX = e.clientX - c.getBoundingClientRect().left; this.draw(); });
    c.addEventListener("pointerleave", () => { this.hoverX = null; this.draw(); });
  }
  attach(host) { host.appendChild(this.view.canvas); this.draw(); }
  setData({ bars, decisionDate, levels, rating }) {
    this.bars = bars || []; this.decision = decisionDate; this.levels = levels || {}; this.rating = rating;
    this.draw();
  }

  cone() {
    const i = this.bars.findIndex((b) => b.d >= this.decision);
    if (i < 21) return null;
    const rets = [];
    for (let k = i - 20; k <= i; k++) rets.push(Math.log(this.bars[k].c / this.bars[k - 1].c));
    const m = rets.reduce((a, b) => a + b, 0) / rets.length;
    const sd = Math.sqrt(rets.reduce((a, b) => a + (b - m) ** 2, 0) / (rets.length - 1));
    return { i, p0: this.bars[i].c, sd };
  }

  draw() {
    const { ctx, w, h } = this.view;
    if (!w) return;
    ctx.clearRect(0, 0, w, h);
    const bars = this.bars;
    if (!bars.length) {
      ctx.fillStyle = C.text; ctx.font = '12px "JetBrains Mono", monospace'; ctx.textAlign = "center";
      ctx.fillText(this.empty || "loading prices…", w / 2, h / 2); return;
    }
    const padL = 8, padR = 64, padT = 14, volH = h * 0.14, padB = 22;
    const cone = this.cone(), horizon = 25;
    const slots = bars.length + (cone ? Math.max(0, horizon - (bars.length - 1 - cone.i)) : 0);
    const plotW = w - padL - padR, step = plotW / slots, bw = Math.max(1, step * 0.62);
    const lv = { entry: mid(this.levels.entry), stop: mid(this.levels.stop), tp: mid(this.levels.tp) };
    let lo = Math.min(...bars.map((b) => b.l)), hi = Math.max(...bars.map((b) => b.h));
    for (const v of Object.values(lv)) if (v) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const coneAt = (t, z) => cone.p0 * Math.exp(z * cone.sd * Math.sqrt(t));
    if (cone) { lo = Math.min(lo, coneAt(horizon, -2)); hi = Math.max(hi, coneAt(horizon, 2)); }
    const pad = (hi - lo) * 0.06; lo -= pad; hi += pad;
    const priceH = h - padT - padB - volH;
    const Y = (p) => padT + (1 - (p - lo) / (hi - lo)) * priceH;
    const X = (i) => padL + (i + 0.5) * step;

    // Dotted grid and price axis.
    ctx.font = '10px "JetBrains Mono", monospace';
    for (let k = 0; k <= 5; k++) {
      const p = lo + ((hi - lo) * k) / 5, y = Y(p);
      ctx.fillStyle = C.grid;
      for (let x = padL; x < w - padR; x += 6) ctx.fillRect(x, y, 1.4, 1);
      ctx.fillStyle = C.text; ctx.textAlign = "left"; ctx.fillText(p.toFixed(p > 100 ? 0 : 2), w - padR + 8, y + 3);
    }

    // Volatility cone from the decision forward.
    if (cone) {
      for (const [z, a] of [[2, 0.06], [1, 0.1]]) {
        ctx.fillStyle = alpha("#38bdf8", a); ctx.beginPath();
        for (let t = 0; t <= horizon; t++) ctx.lineTo(X(cone.i + t), Y(coneAt(t, z)));
        for (let t = horizon; t >= 0; t--) ctx.lineTo(X(cone.i + t), Y(coneAt(t, -z)));
        ctx.fill();
      }
      ctx.setLineDash([2, 4]); ctx.strokeStyle = alpha("#38bdf8", 0.35);
      for (const z of [-2, -1, 1, 2]) { ctx.beginPath(); for (let t = 0; t <= horizon; t++) ctx.lineTo(X(cone.i + t), Y(coneAt(t, z))); ctx.stroke(); }
      ctx.setLineDash([]);
    }

    // Volume.
    const vmax = Math.max(...bars.map((b) => b.v || 0)) || 1;
    bars.forEach((b, i) => {
      const vh = ((b.v || 0) / vmax) * volH * 0.9;
      ctx.fillStyle = alpha(b.c >= b.o ? C.up : C.down, 0.25);
      ctx.fillRect(X(i) - bw / 2, h - padB - vh, bw, vh);
    });
    // Candles.
    bars.forEach((b, i) => {
      const col = b.c >= b.o ? C.up : C.down, x = X(i);
      ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, Y(b.h)); ctx.lineTo(x, Y(b.l)); ctx.stroke();
      const y0 = Y(Math.max(b.o, b.c)), y1 = Y(Math.min(b.o, b.c));
      ctx.fillRect(x - bw / 2, y0, bw, Math.max(1, y1 - y0));
    });

    // Decision marker.
    const di = bars.findIndex((b) => b.d >= this.decision);
    if (this.decision && di >= 0) {
      const x = X(di);
      ctx.strokeStyle = "rgba(245,208,111,0.7)"; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, h - padB); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = "#f5d06f"; ctx.textAlign = "center"; ctx.font = '600 10px "JetBrains Mono", monospace';
      ctx.fillText(`▼ ${this.rating || "DECISION"} ${this.decision.slice(5)}`, Math.min(Math.max(x, 60), w - padR - 60), padT - 2);
    }
    // Levels.
    for (const [key, label] of [["tp", "TP"], ["entry", "ENTRY"], ["stop", "STOP"]]) {
      const v = lv[key]; if (!v) continue;
      const y = Y(v);
      ctx.strokeStyle = C[key]; ctx.setLineDash([6, 4]); ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = C[key]; ctx.fillRect(w - padR + 2, y - 8, padR - 4, 16);
      ctx.fillStyle = "#05080c"; ctx.textAlign = "left"; ctx.font = '600 10px "JetBrains Mono", monospace';
      ctx.fillText(`${label} ${v.toFixed(v > 100 ? 0 : 2)}`, w - padR + 5, y + 3.5);
    }
    // Dates along the bottom.
    ctx.fillStyle = C.text; ctx.textAlign = "center"; ctx.font = '10px "JetBrains Mono", monospace';
    const every = Math.ceil(bars.length / 6);
    bars.forEach((b, i) => { if (i % every === 0) ctx.fillText(b.d.slice(5), X(i), h - 6); });

    // Crosshair readout.
    if (this.hoverX != null) {
      const i = Math.max(0, Math.min(bars.length - 1, Math.round((this.hoverX - padL) / step - 0.5)));
      const b = bars[i], x = X(i);
      ctx.strokeStyle = "rgba(200,215,235,0.25)"; ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, h - padB); ctx.stroke();
      const txt = `${b.d}  O ${b.o}  H ${b.h}  L ${b.l}  C ${b.c}`;
      ctx.font = '10.5px "JetBrains Mono", monospace'; const tw = ctx.measureText(txt).width + 14;
      const bx = Math.min(Math.max(8, x - tw / 2), w - padR - tw);
      ctx.fillStyle = "rgba(8,11,16,0.9)"; ctx.fillRect(bx, padT + 4, tw, 20);
      ctx.fillStyle = b.c >= b.o ? C.up : C.down; ctx.textAlign = "left"; ctx.fillText(txt, bx + 7, padT + 18);
    }
  }
}

// Bars after the decision: did the stop or the target trade first?
export function outcome(bars, decisionDate, levels) {
  const i = bars.findIndex((b) => b.d > decisionDate);
  if (i < 0) return null;
  const stop = mid(levels.stop), tp = mid(levels.tp), entry = mid(levels.entry);
  for (const b of bars.slice(i)) {
    const hitStop = stop && b.l <= stop, hitTp = tp && b.h >= tp;
    if (hitStop && hitTp) return { text: `stop and target both traded on ${b.d}`, tone: "warn" };
    if (hitStop) return { text: `stop ${stop} traded on ${b.d}`, tone: "neg" };
    if (hitTp) return { text: `target ${tp} traded on ${b.d}`, tone: "pos" };
  }
  const last = bars[bars.length - 1];
  const ref = entry || bars[i - 1]?.c;
  const chg = ref ? ((last.c - ref) / ref) * 100 : null;
  return { text: `open: last ${last.c} on ${last.d}${chg != null ? ` (${chg >= 0 ? "+" : ""}${chg.toFixed(1)}% vs ${entry ? "entry" : "decision close"})` : ""}`, tone: chg >= 0 ? "pos" : "neg" };
}
