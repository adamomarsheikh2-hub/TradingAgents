// The "brain": a slowly turning sphere of dots with the desk's numbers wired
// out to either side.
import { makeCanvas, loop, alpha } from "./canvas.js";

const POINTS = 1100;

export class Sphere {
  constructor(host) {
    // Fibonacci lattice: evenly spread points on a unit sphere.
    this.pts = Array.from({ length: POINTS }, (_, i) => {
      const y = 1 - (i / (POINTS - 1)) * 2, r = Math.sqrt(1 - y * y), th = i * Math.PI * (3 - Math.sqrt(5));
      return [Math.cos(th) * r, y, Math.sin(th) * r];
    });
    this.stats = [];
    this.accent = "#3ddc97";
    this.view = makeCanvas(host);
    loop(this.view, (dt, t) => this.draw(t));
  }
  attach(host) { host.appendChild(this.view.canvas); }
  setData({ stats, accent }) { this.stats = stats || []; this.accent = accent || this.accent; }

  draw(t) {
    const { ctx, w, h } = this.view;
    ctx.clearRect(0, 0, w, h);
    const R = Math.min(h * 0.4, w * 0.2), cx = w / 2, cy = h / 2;
    const a = t * 0.12, tilt = 0.38, ca = Math.cos(a), sa = Math.sin(a), ct = Math.cos(tilt), st = Math.sin(tilt);
    const proj = [];
    for (const [x, y, z] of this.pts) {
      const x1 = x * ca + z * sa, z1 = -x * sa + z * ca;
      const y2 = y * ct - z1 * st, z2 = y * st + z1 * ct;
      proj.push([cx + x1 * R, cy + y2 * R, z2]);
    }
    // Faint meridian links between near neighbours on the front.
    ctx.lineWidth = 0.6;
    for (let i = 0; i < proj.length - 34; i += 3) {
      const p = proj[i], q = proj[i + 34];
      if (p[2] > 0.2 && q[2] > 0.2) { ctx.strokeStyle = alpha("#7fa7cf", 0.05 + 0.08 * p[2]); ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); ctx.stroke(); }
    }
    for (const [x, y, z] of proj) {
      const d = (z + 1) / 2;
      ctx.fillStyle = z > 0.55 && ((x * 7 + y * 3) | 0) % 23 === 0 ? alpha(this.accent, 0.9) : `rgba(170,195,225,${0.08 + d * 0.62})`;
      const s = 0.6 + d * 1.3;
      ctx.fillRect(x - s / 2, y - s / 2, s, s);
    }
    const g = ctx.createRadialGradient(cx, cy, R * 0.2, cx, cy, R * 1.25);
    g.addColorStop(0, alpha(this.accent, 0.07)); g.addColorStop(1, alpha(this.accent, 0));
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, R * 1.25, 0, 7); ctx.fill();

    // Callouts: half on each side, wired to a point on the rim.
    const left = this.stats.filter((_, i) => i % 2 === 0), right = this.stats.filter((_, i) => i % 2 === 1);
    const side = (items, dir) => items.forEach((s, i) => {
      const n = items.length, ly = cy + (i - (n - 1) / 2) * Math.min(64, h / (n + 0.5));
      const angle = Math.asin(Math.max(-0.9, Math.min(0.9, (ly - cy) / R)));
      const rx = cx + dir * Math.cos(angle) * R, ry = cy + Math.sin(angle) * R;
      const lx = dir > 0 ? w - 20 : 20, ex = lx - dir * 120;
      ctx.strokeStyle = "rgba(127,167,207,0.35)"; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(rx, ry); ctx.lineTo(ex, ly); ctx.lineTo(lx - dir * 4, ly); ctx.stroke();
      ctx.fillStyle = alpha(this.accent, 0.9); ctx.beginPath(); ctx.arc(rx, ry, 2.2, 0, 7); ctx.fill();
      ctx.textAlign = dir > 0 ? "right" : "left";
      ctx.fillStyle = "#e6edf5"; ctx.font = '500 20px "JetBrains Mono", monospace'; ctx.fillText(s.value, lx, ly - 6);
      ctx.fillStyle = "#6f7d90"; ctx.font = '600 9.5px "JetBrains Mono", monospace'; ctx.fillText(s.label.toUpperCase(), lx, ly + 10);
    });
    side(left, -1); side(right, 1);
  }
}
