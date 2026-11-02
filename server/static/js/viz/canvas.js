// Shared canvas plumbing: a crisp, self-resizing canvas and a frame loop that
// pauses while the tab is hidden or the canvas is off the page.

export function makeCanvas(host, draw) {
  const canvas = document.createElement("canvas");
  canvas.className = "viz-canvas";
  host.appendChild(canvas);
  const ctx = canvas.getContext("2d");
  const view = { w: 0, h: 0, dpr: 1, canvas, ctx };
  const fit = (paint = true) => {
    const r = canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    view.dpr = Math.min(window.devicePixelRatio || 1, 2);
    view.w = r.width; view.h = r.height;
    canvas.width = Math.round(r.width * view.dpr);
    canvas.height = Math.round(r.height * view.dpr);
    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
    if (paint) draw?.();
  };
  new ResizeObserver(() => fit()).observe(canvas);
  fit(false);   // the owner is still being constructed: it paints on its first frame
  return view;
}

export function loop(view, frame) {
  let last = performance.now();
  const tick = (now) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!document.hidden && view.canvas.isConnected && view.w) frame(dt, now / 1000);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

export const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// Hex colour with alpha.
export function alpha(hex, a) {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
