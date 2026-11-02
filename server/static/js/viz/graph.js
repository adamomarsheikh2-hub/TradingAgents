// An Obsidian-style knowledge graph: agents, the tools they pulled, the
// tickers they studied and the calls they made, as glowing dots on a force
// layout. Drag nodes, scroll to zoom, drag the background to pan, hover to
// light up a node's neighbourhood, click an agent to inspect it.
import { makeCanvas, loop, alpha } from "./canvas.js";

const KIND = {
  team: { r: 9, label: true },
  agent: { r: 6.5, label: true },
  tool: { r: 3.6, label: true },
  ticker: { r: 8, label: true },
  decision: { r: 5, label: true },
  pull: { r: 1.6, label: false },
  note: { r: 1.9, label: false },
};

export class Graph {
  constructor(host, { onPick } = {}) {
    this.nodes = []; this.links = []; this.byId = new Map();
    this.cam = { x: 0, y: 0, k: 1 };
    this.hover = null; this.drag = null; this.onPick = onPick;
    this.stars = Array.from({ length: 260 }, () => ({ x: Math.random(), y: Math.random(), a: Math.random() * 0.5 + 0.1, r: Math.random() * 1.1 + 0.2 }));
    this.view = makeCanvas(host, () => this.draw());
    // Small screens start zoomed out so the whole vault fits.
    this.cam.k = Math.min(1, Math.max(0.42, (this.view.w || 900) / 900));
    this.bind();
    this.heat = 1;
    loop(this.view, (dt, t) => { this.step(dt); this.draw(t); });
  }

  attach(host) { host.appendChild(this.view.canvas); }

  // Replace the data, keeping the positions of nodes that stay.
  setData({ nodes, links }) {
    const old = this.byId;
    this.byId = new Map();
    this.nodes = nodes.map((n) => {
      const prev = old.get(n.id);
      const anchor = n.near && (old.get(n.near) || this.byId.get(n.near));
      const node = prev ? Object.assign(prev, n) : {
        ...n, vx: 0, vy: 0,
        x: anchor ? anchor.x + (Math.random() - 0.5) * 60 : (Math.random() - 0.5) * 420,
        y: anchor ? anchor.y + (Math.random() - 0.5) * 60 : (Math.random() - 0.5) * 320,
      };
      this.byId.set(n.id, node);
      return node;
    });
    this.links = links.filter((l) => this.byId.has(l.s) && this.byId.has(l.t)).map((l) => ({ ...l, a: this.byId.get(l.s), b: this.byId.get(l.t) }));
    this.neighbours = new Map(this.nodes.map((n) => [n.id, new Set([n.id])]));
    for (const l of this.links) { this.neighbours.get(l.s).add(l.t); this.neighbours.get(l.t).add(l.s); }
    if (this.nodes.some((n) => !old.has(n.id))) this.heat = Math.max(this.heat, 0.6);
  }

  step(dt) {
    const N = this.nodes, heat = Math.max(this.heat, 0.035);
    this.heat *= 0.992;
    // Repulsion between every pair (a few hundred nodes is cheap enough).
    for (let i = 0; i < N.length; i++) {
      const a = N[i];
      for (let j = i + 1; j < N.length; j++) {
        const b = N[j];
        let dx = a.x - b.x, dy = a.y - b.y, d2 = dx * dx + dy * dy + 0.01;
        if (d2 > 90000) continue;
        const f = ((a.mass || 1) * (b.mass || 1) * 900) / d2;
        const d = Math.sqrt(d2); dx /= d; dy /= d;
        a.vx += dx * f; a.vy += dy * f; b.vx -= dx * f; b.vy -= dy * f;
      }
    }
    for (const l of this.links) {
      const dx = l.b.x - l.a.x, dy = l.b.y - l.a.y, d = Math.sqrt(dx * dx + dy * dy) || 1;
      const f = ((d - (l.len || 40)) * (l.k || 0.04));
      const fx = (dx / d) * f, fy = (dy / d) * f;
      l.a.vx += fx; l.a.vy += fy; l.b.vx -= fx; l.b.vy -= fy;
    }
    for (const n of N) {
      n.vx -= n.x * 0.0025; n.vy -= n.y * 0.0025;          // gentle pull to the centre
      if (n === this.drag?.node) { n.vx = n.vy = 0; continue; }
      n.vx *= 0.82; n.vy *= 0.82;
      n.x += n.vx * heat * 2.2; n.y += n.vy * heat * 2.2;
    }
  }

  draw(t = 0) {
    const { ctx, w, h } = this.view;
    if (!w) return;
    ctx.clearRect(0, 0, w, h);
    for (const s of this.stars) {   // the vault's background dust
      ctx.fillStyle = `rgba(150,170,200,${s.a * (0.6 + 0.4 * Math.sin(t * 0.6 + s.x * 20))})`;
      ctx.fillRect(s.x * w, s.y * h, s.r, s.r);
    }
    const { x: cx, y: cy, k } = this.cam;
    const X = (n) => w / 2 + (n.x + cx) * k, Y = (n) => h / 2 + (n.y + cy) * k;
    const lit = this.hover ? this.neighbours.get(this.hover.id) : null;

    ctx.lineWidth = 1;
    for (const l of this.links) {
      const on = lit && lit.has(l.s) && lit.has(l.t);
      ctx.strokeStyle = on ? alpha(l.a.color || "#8fb3d9", 0.75) : lit ? "rgba(120,140,170,0.05)" : `rgba(120,150,190,${l.faint ? 0.07 : 0.16})`;
      ctx.beginPath(); ctx.moveTo(X(l.a), Y(l.a)); ctx.lineTo(X(l.b), Y(l.b)); ctx.stroke();
    }
    for (const n of this.nodes) {
      const r = (KIND[n.kind]?.r || 2) * (n.scale || 1) * Math.max(0.7, Math.sqrt(k));
      const x = X(n), y = Y(n), dim = lit && !lit.has(n.id);
      const color = n.color || "#9fb4cc";
      if (!dim && r > 3) {
        const g = ctx.createRadialGradient(x, y, 0, x, y, r * 4);
        g.addColorStop(0, alpha(color, n.pulse ? 0.45 : 0.28)); g.addColorStop(1, alpha(color, 0));
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r * 4, 0, 7); ctx.fill();
      }
      ctx.fillStyle = dim ? alpha(color, 0.12) : color;
      ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
      if (n.pulse && !dim) {
        ctx.strokeStyle = alpha(color, 0.6 - 0.5 * ((t * 0.8) % 1));
        ctx.beginPath(); ctx.arc(x, y, r + 4 + 10 * ((t * 0.8) % 1), 0, 7); ctx.stroke();
      }
    }
    // Labels last, so they sit on top.
    ctx.textAlign = "center";
    for (const n of this.nodes) {
      const show = KIND[n.kind]?.label && (k > 0.75 || n.kind !== "tool") || this.hover === n;
      if (!show || (lit && !lit.has(n.id))) continue;
      const r = (KIND[n.kind]?.r || 2) * (n.scale || 1);
      ctx.font = `${n.kind === "team" || n.kind === "ticker" ? 600 : 500} ${n.kind === "tool" ? 10 : 11}px "JetBrains Mono", monospace`;
      ctx.fillStyle = n.kind === "tool" ? "rgba(160,176,196,0.75)" : "rgba(226,234,244,0.92)";
      ctx.fillText(n.label, X(n), Y(n) + r * Math.max(0.7, Math.sqrt(k)) + 13);
    }
    if (this.hover?.detail) {
      const x = X(this.hover) + 14, y = Y(this.hover) - 14;
      ctx.font = '11px "JetBrains Mono", monospace';
      const tw = Math.min(320, ctx.measureText(this.hover.detail).width) + 16;
      ctx.fillStyle = "rgba(8,11,16,0.92)"; ctx.strokeStyle = alpha(this.hover.color || "#8fb3d9", 0.6);
      ctx.fillRect(x, y - 18, tw, 24); ctx.strokeRect(x + 0.5, y - 17.5, tw - 1, 23);
      ctx.fillStyle = "#dbe6f2"; ctx.textAlign = "left"; ctx.fillText(this.hover.detail.slice(0, 48), x + 8, y - 2);
    }
  }

  pick(px, py) {
    const { w, h } = this.view, { x: cx, y: cy, k } = this.cam;
    let best = null, bestD = 14 * 14;
    for (const n of this.nodes) {
      const dx = w / 2 + (n.x + cx) * k - px, dy = h / 2 + (n.y + cy) * k - py, d = dx * dx + dy * dy;
      if (d < bestD) { best = n; bestD = d; }
    }
    return best;
  }

  bind() {
    const c = this.view.canvas;
    const pos = (e) => { const r = c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    c.addEventListener("pointerdown", (e) => {
      const [x, y] = pos(e); const node = this.pick(x, y);
      this.drag = { node, x, y, moved: false, cam: { ...this.cam } };
      c.setPointerCapture(e.pointerId);
    });
    c.addEventListener("pointermove", (e) => {
      const [x, y] = pos(e);
      if (this.drag) {
        const dx = x - this.drag.x, dy = y - this.drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 3) this.drag.moved = true;
        if (this.drag.node) { this.drag.node.x += (e.movementX || 0) / this.cam.k; this.drag.node.y += (e.movementY || 0) / this.cam.k; this.heat = Math.max(this.heat, 0.3); }
        else { this.cam.x = this.drag.cam.x + dx / this.cam.k; this.cam.y = this.drag.cam.y + dy / this.cam.k; }
      } else this.hover = this.pick(x, y);
      c.style.cursor = this.hover ? "pointer" : this.drag ? "grabbing" : "grab";
    });
    c.addEventListener("pointerup", () => {
      if (this.drag && !this.drag.moved && this.drag.node && this.onPick) this.onPick(this.drag.node);
      this.drag = null;
    });
    c.addEventListener("pointerleave", () => { this.hover = null; });
    c.addEventListener("wheel", (e) => {
      e.preventDefault();
      this.cam.k = Math.min(3.5, Math.max(0.35, this.cam.k * Math.exp(-e.deltaY * 0.0012)));
    }, { passive: false });
  }
}
