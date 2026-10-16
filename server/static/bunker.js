// The command bunker in 3D: an underground base cut open like a dollhouse, one
// room per team, one soldier per agent. Bunker.handle(event) animates it from
// the run's event stream (live over SSE, or a replay).
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { CSS2DRenderer, CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

const W = 30, D = 22, H = 3.6;   // footprint (x by z) and wall height, metres
const WALK = 1.9;                // walking speed, m/s

// ------------------------------------------------------------------ layout
const ROOMS = {
  INTEL: { name: "INTEL CENTER", x0: 0, x1: 12, z0: 0, z1: 11, floor: "#1a2533" },
  WAR: { name: "WAR ROOM", x0: 12, x1: 21, z0: 0, z1: 11, floor: "#1d2230" },
  OPS: { name: "OPS CENTER", x0: 21, x1: 30, z0: 0, z1: 11, floor: "#182630" },
  TAC: { name: "TACTICAL REVIEW", x0: 0, x1: 13, z0: 11, z1: 22, floor: "#1d2133" },
  HQ: { name: "COMMANDER HQ", x0: 13, x1: 30, z0: 11, z1: 22, floor: "#22222b" },
};
const DOORS = {
  "INTEL|WAR": [12, 8.6], "WAR|OPS": [21, 8.6], "OPS|HQ": [26.5, 11],
  "TAC|HQ": [13, 18.5], "INTEL|TAC": [6, 11], "WAR|HQ": [16.5, 11],
};
const ROUTES = {
  "INTEL>WAR": [[10.6, 10.2], DOORS["INTEL|WAR"], [13.6, 9.4]],
  "INTEL>HQ": [[6, 10.2], DOORS["INTEL|TAC"], [6, 12.3], [10.6, 13.0], [11.6, 18.5], DOORS["TAC|HQ"], [16.5, 19.5]],
  "WAR>OPS": [[19.6, 9.6], DOORS["WAR|OPS"], [22.6, 8.4]],
  "OPS>TAC": [[26.5, 9.6], DOORS["OPS|HQ"], [26, 12.8], [17, 12.8], DOORS["TAC|HQ"], [11, 20]],
  "TAC>HQ": [[11, 20.3], DOORS["TAC|HQ"], [17.5, 19.6]],
};

// Agents: room, call sign, idle spot, duty spot, what they face there, seated or not.
const AGENTS = {
  "Market Analyst": { room: "INTEL", code: "MKT", home: [3.2, 6.2], spot: [2.75, 4.05], look: [2.75, 2], seated: true, uniform: "#3a6fb0", skin: "#e0b48f", hat: "cap" },
  "News Analyst": { room: "INTEL", code: "NEWS", home: [5.4, 6.4], spot: [6.25, 4.05], look: [6.25, 2], seated: true, uniform: "#3a6fb0", skin: "#8d5a3b", hat: "cap" },
  "Sentiment Analyst": { room: "INTEL", code: "SENT", home: [8.5, 6.2], spot: [9.75, 4.05], look: [9.75, 2], seated: true, uniform: "#3a6fb0", skin: "#c99a74", hat: "cap" },
  "Fundamentals Analyst": { room: "INTEL", code: "FUND", home: [1.9, 9.9], spot: [3.3, 8.95], look: [3.3, 7], seated: true, uniform: "#3a6fb0", skin: "#f1c7a3", hat: "cap" },
  "Memory Log": { room: "INTEL", code: "ARCH", home: [7.9, 10.0], spot: [9.9, 9.7], look: [9.9, 8], seated: false, uniform: "#56657a", skin: "#b07d58", hat: "cap" },
  "Bull Researcher": { room: "WAR", code: "BULL", home: [13.4, 9.8], spot: [15.2, 7.8], look: [16.5, 5.4], seated: false, uniform: "#3c8c5e", skin: "#d9a57f", hat: "beret" },
  "Bear Researcher": { room: "WAR", code: "BEAR", home: [20.0, 9.8], spot: [17.8, 7.8], look: [16.5, 5.4], seated: false, uniform: "#a8493b", skin: "#a26a48", hat: "beret" },
  "Research Manager": { room: "WAR", code: "COL", home: [19.2, 2.0], spot: [16.5, 2.75], look: [16.5, 5.4], seated: false, uniform: "#8f7442", skin: "#e8bf9a", hat: "peak", rank: "officer" },
  "Trader": { room: "OPS", code: "TRDR", home: [23.4, 8.4], spot: [25.6, 4.6], look: [25.6, 2], seated: true, uniform: "#2c7f7a", skin: "#c48d66", hat: "cap" },
  "Aggressive Analyst": { room: "TAC", code: "AGGR", home: [2.0, 13.2], spot: [4.0, 18.9], look: [6.5, 16.5], seated: false, uniform: "#a9503a", skin: "#e2b089", hat: "helmet" },
  "Conservative Analyst": { room: "TAC", code: "CONS", home: [11.3, 13.2], via: [[10.6, 19.8]], spot: [6.5, 19.6], look: [6.5, 16.5], seated: false, uniform: "#56785f", skin: "#9c6644", hat: "helmet" },
  "Neutral Analyst": { room: "TAC", code: "NEUT", home: [11.6, 20.9], spot: [9.0, 18.9], look: [6.5, 16.5], seated: false, uniform: "#6e7a8e", skin: "#d6a684", hat: "helmet" },
  "Portfolio Manager": { room: "HQ", code: "GEN", home: [25.6, 20.6], via: [[25.8, 14.1]], spot: [22, 14.3], look: [22, 20], seated: false, uniform: "#22385c", skin: "#e4b896", hat: "peak", rank: "general" },
};
const HANDOFF = {
  "Market Analyst": "INTEL>WAR", "News Analyst": "INTEL>WAR", "Sentiment Analyst": "INTEL>WAR",
  "Fundamentals Analyst": "INTEL>WAR", "Memory Log": "INTEL>HQ", "Research Manager": "WAR>OPS",
  "Trader": "OPS>TAC", "Neutral Analyst": "TAC>HQ",
};
const ROOM_OF = Object.fromEntries(Object.entries(AGENTS).map(([n, s]) => [n, s.room]));

// ---------------------------------------------------------------- textures
function canvasTex(w, h, draw, repeat) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  draw(c.getContext("2d"), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(...repeat); }
  return t;
}
function speckle(ctx, w, h, n, alpha, light = 255) {
  for (let i = 0; i < n; i++) {
    const v = Math.random() < 0.5 ? 0 : light;
    ctx.fillStyle = `rgba(${v},${v},${v},${Math.random() * alpha})`;
    ctx.fillRect(Math.random() * w, Math.random() * h, 1 + Math.random() * 2, 1 + Math.random() * 2);
  }
}
const concreteTex = (base, panel) => canvasTex(512, 512, (ctx, w, h) => {
  ctx.fillStyle = base; ctx.fillRect(0, 0, w, h);
  speckle(ctx, w, h, 9000, 0.09);
  for (let i = 0; i < 26; i++) {   // stains
    const x = Math.random() * w, y = Math.random() * h;
    const g = ctx.createRadialGradient(x, y, 0, x, y, 60 + Math.random() * 120);
    g.addColorStop(0, "rgba(0,0,0,0.10)"); g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  }
  if (panel) {
    ctx.strokeStyle = "rgba(0,0,0,0.45)"; ctx.lineWidth = 3;
    ctx.strokeRect(1.5, 1.5, w - 3, h - 3);
    ctx.strokeStyle = "rgba(255,255,255,0.05)"; ctx.lineWidth = 1;
    ctx.strokeRect(5, 5, w - 10, h - 10);
    ctx.fillStyle = "rgba(0,0,0,0.5)";
    for (const [x, y] of [[18, 18], [w - 18, 18], [18, h - 18], [w - 18, h - 18]]) { ctx.beginPath(); ctx.arc(x, y, 4, 0, 7); ctx.fill(); }
  }
}, [1, 1]);
const floorTex = (base) => canvasTex(512, 512, (ctx, w, h) => {
  ctx.fillStyle = base; ctx.fillRect(0, 0, w, h);
  speckle(ctx, w, h, 6000, 0.06);
  ctx.strokeStyle = "rgba(0,0,0,0.55)"; ctx.lineWidth = 3;
  for (let i = 0; i <= 4; i++) { ctx.beginPath(); ctx.moveTo(i * 128, 0); ctx.lineTo(i * 128, h); ctx.stroke(); ctx.beginPath(); ctx.moveTo(0, i * 128); ctx.lineTo(w, i * 128); ctx.stroke(); }
  ctx.strokeStyle = "rgba(255,255,255,0.04)"; ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) { ctx.beginPath(); ctx.moveTo(i * 128 + 2, 0); ctx.lineTo(i * 128 + 2, h); ctx.stroke(); }
}, [1, 1]);
const hazardTex = () => canvasTex(256, 64, (ctx, w, h) => {
  ctx.fillStyle = "#d9a300"; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#111";
  for (let x = -h; x < w + h; x += 40) { ctx.beginPath(); ctx.moveTo(x, h); ctx.lineTo(x + 20, h); ctx.lineTo(x + 20 + h, 0); ctx.lineTo(x + h, 0); ctx.fill(); }
  speckle(ctx, w, h, 800, 0.25, 0);
});
const rackTex = () => canvasTex(128, 256, (ctx, w, h) => {
  ctx.fillStyle = "#0b0f15"; ctx.fillRect(0, 0, w, h);
  for (let y = 8; y < h - 8; y += 14) {
    ctx.fillStyle = "#1a212c"; ctx.fillRect(6, y, w - 12, 11);
    for (let x = 12; x < w - 20; x += 9) {
      const r = Math.random();
      ctx.fillStyle = r < 0.55 ? "#2fd17f" : r < 0.8 ? "#3aa7ff" : r < 0.9 ? "#ffb547" : "#202a36";
      ctx.fillRect(x, y + 4, 3, 3);
    }
  }
});

// ---------------------------------------------------------------- materials
const M = {};
function mats() {
  const std = (o) => new THREE.MeshStandardMaterial(o);
  M.wall = std({ map: concreteTex("#4a5262", true), roughness: 0.92 });
  M.wallDark = std({ map: concreteTex("#3a414f", true), roughness: 0.95 });
  M.slab = std({ map: concreteTex("#5b6270"), roughness: 0.9 });
  M.earth = std({ map: canvasTex(256, 256, (c, w, h) => { c.fillStyle = "#2a2018"; c.fillRect(0, 0, w, h); speckle(c, w, h, 5000, 0.35); for (let i = 0; i < 40; i++) { c.fillStyle = `rgba(90,80,70,${Math.random() * 0.4})`; c.beginPath(); c.ellipse(Math.random() * w, Math.random() * h, 3 + Math.random() * 9, 2 + Math.random() * 6, Math.random() * 3, 0, 7); c.fill(); } }, [6, 1]), roughness: 1 });
  M.metal = std({ color: "#5d6878", roughness: 0.45, metalness: 0.75 });
  M.metalDark = std({ color: "#2b323d", roughness: 0.5, metalness: 0.7 });
  M.steelTop = std({ color: "#3c4656", roughness: 0.35, metalness: 0.6 });
  M.desk = std({ color: "#2e3644", roughness: 0.55, metalness: 0.35 });
  M.wood = std({ color: "#3b2a1c", roughness: 0.5, metalness: 0.05 });
  M.chair = std({ color: "#1c222c", roughness: 0.7 });
  M.glass = new THREE.MeshPhysicalMaterial({ color: "#9fd4ff", roughness: 0.05, metalness: 0, transparent: true, opacity: 0.12, depthWrite: false });
  M.hazard = std({ map: hazardTex(), roughness: 0.8 });
  const rack = rackTex();
  M.rack = std({ map: rack, emissiveMap: rack, emissive: new THREE.Color("#ffffff"), emissiveIntensity: 0.6, roughness: 0.6, metalness: 0.3 });
  M.boot = std({ color: "#15181d", roughness: 0.6 });
  M.trousers = std({ color: "#232a33", roughness: 0.85 });
  M.belt = std({ color: "#121418", roughness: 0.6 });
  M.gold = std({ color: "#d9b44a", roughness: 0.3, metalness: 0.9 });
  M.folder = std({ color: "#d6b56a", roughness: 0.8 });
  M.lightStrip = new THREE.MeshBasicMaterial({ color: "#cfe8ff", toneMapped: false });
  M.cable = std({ color: "#1a1d22", roughness: 0.7 });
  M.pipe = std({ color: "#6b7280", roughness: 0.4, metalness: 0.8 });
  M.pipeYellow = std({ color: "#b8902a", roughness: 0.5, metalness: 0.5 });
}

// ------------------------------------------------------------------ helpers
let scene, camera, renderer, labels, composer, controls, clock;
const animated = [];   // functions(t, dt) run every frame
const add = (obj, parent = scene) => { parent.add(obj); return obj; };

function mesh(geo, mat, x, y, z, opts = {}) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = opts.cast !== false;
  m.receiveShadow = opts.receive !== false;
  return add(m, opts.parent);
}
// A box given by its floor-plan extents and height range.
function block(x0, x1, z0, z1, y0, y1, mat, opts = {}) {
  const geo = opts.round
    ? new RoundedBoxGeometry(x1 - x0, y1 - y0, z1 - z0, 2, Math.min(opts.round, (y1 - y0) / 2.2, (x1 - x0) / 2.2, (z1 - z0) / 2.2))
    : new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0);
  return mesh(geo, mat, (x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, opts);
}

// A live screen: a canvas the scene redraws, shown unlit so it glows.
function makeScreen(w, h, px, draw) {
  const c = document.createElement("canvas");
  c.width = px; c.height = Math.round(px * h / w);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.MeshBasicMaterial({ map: tex, toneMapped: false });
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
  const screen = { c, ctx: c.getContext("2d"), tex, plane, state: {}, draw };
  screen.redraw = () => { draw(screen.ctx, c.width, c.height, screen.state); tex.needsUpdate = true; };
  screen.redraw();
  return screen;
}
function screenFrame(screen, x, y, z, ry, w, h) {
  const g = new THREE.Group();
  g.position.set(x, y, z); g.rotation.y = ry;
  const bezel = new THREE.Mesh(new RoundedBoxGeometry(w + 0.16, h + 0.16, 0.08, 2, 0.03), M.metalDark);
  bezel.castShadow = true;
  g.add(bezel);
  screen.plane.position.z = 0.045;
  g.add(screen.plane);
  const glow = new THREE.PointLight("#5cc2ff", 1.6, 4.5, 2);
  glow.position.set(0, 0, 0.8);
  g.add(glow);
  return add(g);
}

// ------------------------------------------------------------- screen art
const FONT = "'Share Tech Mono', ui-monospace, monospace";
function scrBase(ctx, w, h, title, accent = "#4fc3ff") {
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, "#06182a"); g.addColorStop(1, "#030b15");
  ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = "rgba(79,195,255,0.08)"; ctx.lineWidth = 1;
  for (let x = 0; x < w; x += 32) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
  for (let y = 0; y < h; y += 32) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
  ctx.fillStyle = accent; ctx.font = `bold ${Math.round(h * 0.085)}px ${FONT}`;
  ctx.textBaseline = "top"; ctx.textAlign = "left"; ctx.fillText(title, w * 0.03, h * 0.05);
  ctx.fillStyle = "rgba(255,255,255,0.03)";
  for (let y = 0; y < h; y += 4) ctx.fillRect(0, y, w, 1);
}
const drawIntel = (ctx, w, h, s) => {
  scrBase(ctx, w, h, "SIGINT FEED");
  ctx.textAlign = "right"; ctx.fillStyle = "#8fd3ff"; ctx.font = `${Math.round(h * 0.075)}px ${FONT}`;
  ctx.fillText(s.ticker || "NO TARGET", w * 0.97, h * 0.06); ctx.textAlign = "left";
  const pts = s.trace || (s.trace = Array.from({ length: 40 }, (_, i) => 0.5 + Math.sin(i / 3) * 0.12 + (Math.random() - 0.5) * 0.1));
  ctx.strokeStyle = "#4fc3ff"; ctx.lineWidth = 3; ctx.beginPath();
  pts.forEach((p, i) => { const x = w * 0.04 + (i / (pts.length - 1)) * w * 0.5, y = h * (0.25 + p * 0.6); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
  ctx.stroke();
  ctx.fillStyle = "rgba(79,195,255,0.12)"; ctx.lineTo(w * 0.54, h * 0.95); ctx.lineTo(w * 0.04, h * 0.95); ctx.fill();
  ctx.font = `${Math.round(h * 0.07)}px ${FONT}`;
  const lines = (s.lines || []).slice(-6);
  lines.forEach((l, i) => { ctx.fillStyle = i === lines.length - 1 ? "#e6f6ff" : "#5d8fb3"; ctx.fillText(l, w * 0.58, h * (0.22 + i * 0.12)); });
};
const drawWar = (ctx, w, h, s) => {
  scrBase(ctx, w, h, "DEBATE", "#ffb547");
  ctx.font = `bold ${Math.round(h * 0.2)}px ${FONT}`;
  ctx.fillStyle = s.side === "bull" ? "#39d98a" : "#24412f"; ctx.fillText("BULL ▲", w * 0.05, h * 0.3);
  ctx.textAlign = "right"; ctx.fillStyle = s.side === "bear" ? "#ff4d5e" : "#4a2329"; ctx.fillText("▼ BEAR", w * 0.95, h * 0.3);
  ctx.textAlign = "center"; ctx.fillStyle = "#cfe3f5"; ctx.font = `${Math.round(h * 0.09)}px ${FONT}`;
  ctx.fillText(s.status || "STANDBY", w / 2, h * 0.78); ctx.textAlign = "left";
};
const drawOps = (ctx, w, h, s) => {
  scrBase(ctx, w, h, `OPERATION ${s.ticker || "—"}`, "#6fe0d2");
  const lv = s.levels;
  ctx.font = `${Math.round(h * 0.085)}px ${FONT}`;
  if (!lv) { ctx.fillStyle = "#5d8fb3"; ctx.fillText(s.status || "AWAITING PLAN", w * 0.04, h * 0.4); return; }
  [["TP", lv.tp, "#39d98a"], ["ENTRY", lv.entry, "#4fc3ff"], ["STOP", lv.stop, "#ff4d5e"]].forEach(([label, v, col], i) => {
    const y = h * (0.3 + i * 0.22);
    ctx.strokeStyle = col; ctx.setLineDash([10, 6]); ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(w * 0.42, y); ctx.lineTo(w * 0.96, y); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = col; ctx.fillText(`${label} ${v || "—"}`, w * 0.04, y - h * 0.05);
  });
};
const drawRisk = (ctx, w, h, s) => {
  scrBase(ctx, w, h, "RISK REVIEW", "#b69cff");
  ["AGGR", "CONS", "NEUT"].forEach((code, i) => {
    const turns = (s.turns || {})[code] || 0, x = w * (0.1 + i * 0.3), bh = Math.min(0.55, 0.12 + turns * 0.18) * h;
    ctx.fillStyle = "#211a3d"; ctx.fillRect(x, h * 0.25, w * 0.18, h * 0.55);
    ctx.fillStyle = s.active === code ? "#c9b6ff" : "#8f7cff"; ctx.fillRect(x, h * 0.8 - (turns ? bh : 0), w * 0.18, turns ? bh : 0);
    ctx.fillStyle = "#cfc6ff"; ctx.font = `${Math.round(h * 0.08)}px ${FONT}`; ctx.fillText(code, x, h * 0.84);
  });
};
const RATING_COLOR = { BUY: "#39d98a", OVERWEIGHT: "#39d98a", SELL: "#ff4d5e", UNDERWEIGHT: "#ff4d5e", HOLD: "#ffb547", REVIEW: "#ffb547" };
const drawHQ = (ctx, w, h, s) => {
  scrBase(ctx, w, h, "COMMAND DECISION", "#e8c35a");
  ctx.textAlign = "center";
  ctx.fillStyle = RATING_COLOR[s.rating] || "#5d7590";
  ctx.font = `bold ${Math.round(h * (s.rating ? 0.36 : 0.13))}px ${FONT}`;
  ctx.fillText(s.rating || s.status || "AWAITING ORDERS", w / 2, h * (s.rating ? 0.32 : 0.45));
  ctx.textAlign = "left";
};
const drawMap = (ctx, w, h) => {
  ctx.fillStyle = "#04202a"; ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = "rgba(111,224,210,0.18)"; ctx.lineWidth = 1;
  for (let x = 0; x < w; x += 24) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
  for (let y = 0; y < h; y += 24) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
  ctx.strokeStyle = "#6fe0d2"; ctx.lineWidth = 3; ctx.beginPath();
  for (let i = 0; i <= 60; i++) { const x = (i / 60) * w, y = h * (0.6 - 0.25 * Math.sin(i / 9) - i / 300 + (Math.random() - 0.5) * 0.04); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
  ctx.stroke();
  ctx.fillStyle = "#ffb547"; ctx.beginPath(); ctx.arc(w * 0.7, h * 0.32, 7, 0, 7); ctx.fill();
  ctx.strokeStyle = "rgba(255,181,71,0.6)"; ctx.beginPath(); ctx.arc(w * 0.7, h * 0.32, 16, 0, 7); ctx.stroke();
};

// ---------------------------------------------------------------- the base
const screens = {};
const alarms = {};
let stampObj, stampEl;

function wallTex(len) {
  const m = M.wall.clone();
  m.map = M.wall.map.clone();
  m.map.repeat.set(len / 3.6, 1);
  m.map.needsUpdate = true;
  return m;
}

function buildShell() {
  // Earth and the cutaway slab.
  block(-0.4, W + 0.4, -0.4, D + 0.4, -3.2, -0.35, M.earth, { cast: false });
  block(-0.4, W + 0.4, -0.4, D + 0.4, -0.35, 0, M.slab, { cast: false });
  // Back walls, thick, with a steel lip on top.
  block(-0.4, 0, -0.4, D, 0, H, wallTex(D), { cast: false });
  block(-0.4, W, -0.4, 0, 0, H, wallTex(W), { cast: false });
  block(-0.55, W, -0.55, -0.25, H, H + 0.18, M.metalDark);
  block(-0.55, -0.25, -0.55, D, H, H + 0.18, M.metalDark);
  // Low kerbs where the base was cut open.
  block(-0.4, W + 0.4, D, D + 0.4, 0, 0.22, M.wallDark);
  block(W, W + 0.4, -0.4, D, 0, 0.22, M.wallDark);

  // Pipes and a cable tray along the walls.
  const pipeAlongX = (z, y, r, mat) => { const p = mesh(new THREE.CylinderGeometry(r, r, W, 14), mat, W / 2, y, z); p.rotation.z = Math.PI / 2; };
  const pipeAlongZ = (x, y, r, mat) => { const p = mesh(new THREE.CylinderGeometry(r, r, D, 14), mat, x, y, D / 2); p.rotation.x = Math.PI / 2; };
  pipeAlongX(0.18, 3.25, 0.08, M.pipe); pipeAlongX(0.38, 3.33, 0.06, M.pipeYellow); pipeAlongZ(0.18, 3.25, 0.08, M.pipe);
  block(0, W, 0.05, 0.55, 2.95, 3.0, M.metalDark);
  for (let x = 1.5; x < W; x += 3) block(x - 0.04, x + 0.04, 0, 0.55, 2.95, 3.25, M.metalDark);

  // Room floors, signs, lights, alarms.
  for (const [key, r] of Object.entries(ROOMS)) {
    const tex = floorTex(r.floor);
    tex.repeat.set((r.x1 - r.x0) / 2, (r.z1 - r.z0) / 2);
    const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.42, metalness: 0.15 });
    const f = mesh(new THREE.PlaneGeometry(r.x1 - r.x0, r.z1 - r.z0), mat, (r.x0 + r.x1) / 2, 0.002, (r.z0 + r.z1) / 2, { cast: false });
    f.rotation.x = -Math.PI / 2;
    roomSign(r);
    roomLights(key, r);
  }

  // Partitions: a solid lower wall, glass above, steel posts; gaps for doors.
  const part = (x0, x1, z0, z1) => {
    block(x0, x1, z0, z1, 0, 1.05, M.wallDark);
    block(x0 - 0.01, x1 + 0.01, z0 - 0.01, z1 + 0.01, 1.05, 1.12, M.metal);
    const glass = block(x0 + 0.03, x1 - 0.03, z0 + 0.03, z1 - 0.03, 1.12, 2.5, M.glass, { cast: false, receive: false });
    glass.renderOrder = 2;
    block(x0 - 0.01, x1 + 0.01, z0 - 0.01, z1 + 0.01, 2.5, 2.58, M.metal);
    const along = x1 - x0 > z1 - z0, len = along ? x1 - x0 : z1 - z0, n = Math.max(1, Math.round(len / 2.2));
    for (let i = 0; i <= n; i++) {
      const p = (along ? x0 : z0) + (i / n) * len;
      if (along) block(p - 0.05, p + 0.05, z0 - 0.02, z1 + 0.02, 0, 2.58, M.metal);
      else block(x0 - 0.02, x1 + 0.02, p - 0.05, p + 0.05, 0, 2.58, M.metal);
    }
  };
  const T = 0.12;
  part(12 - T, 12 + T, 0, 7.6); part(12 - T, 12 + T, 9.6, 11);
  part(21 - T, 21 + T, 0, 7.6); part(21 - T, 21 + T, 9.6, 11);
  part(0, 5, 11 - T, 11 + T); part(7, 15.5, 11 - T, 11 + T); part(17.5, 25.5, 11 - T, 11 + T); part(27.5, 30, 11 - T, 11 + T);
  part(13 - T, 13 + T, 11 + T, 17.5); part(13 - T, 13 + T, 19.5, 22);
  // Hazard stripes across every doorway.
  for (const [key, [x, z]] of Object.entries(DOORS)) {
    const across = ["INTEL|WAR", "WAR|OPS", "TAC|HQ"].includes(key);
    const s = mesh(new THREE.PlaneGeometry(2, 0.45), M.hazard, x, 0.004, z, { cast: false });
    s.rotation.x = -Math.PI / 2;
    if (across) s.rotation.z = Math.PI / 2;
  }
}

function roomSign(r) {
  const div = document.createElement("div");
  div.className = "room-sign";
  div.textContent = r.name;
  const o = new CSS2DObject(div);
  o.position.set((r.x0 + r.x1) / 2, 0.05, r.z1 - 0.5);
  scene.add(o);
}

function roomLights(key, r) {
  const cx = (r.x0 + r.x1) / 2, cz = (r.z0 + r.z1) / 2;
  const n = r.x1 - r.x0 > 12 ? 3 : 2;
  for (let i = 0; i < n; i++) {
    const x = r.x0 + ((i + 1) / (n + 1)) * (r.x1 - r.x0);
    block(x - 0.9, x + 0.9, cz - 0.09, cz + 0.09, 3.05, 3.12, M.metalDark, { cast: false });
    block(x - 0.85, x + 0.85, cz - 0.05, cz + 0.05, 3.0, 3.05, M.lightStrip, { cast: false, receive: false });
    for (const dx of [-0.7, 0.7]) block(x + dx - 0.01, x + dx + 0.01, cz - 0.01, cz + 0.01, 3.12, H, M.cable, { cast: false });
    const l = new THREE.PointLight("#d6ebff", 22, 10, 2);
    l.position.set(x, 2.7, cz);
    add(l);
  }
  // A red rotating alarm beacon, dark until something fails.
  const beacon = new THREE.Group();
  if (key === "HQ") { beacon.position.set(29.7, 2.45, 11.5); block(29.62, 29.78, 11.42, 11.58, 0, 2.45, M.metal); }
  else if (r.z0 === 0) beacon.position.set(cx, 3.45, 0.15);
  else beacon.position.set(0.15, 3.45, cz);
  const dome = new THREE.Mesh(new THREE.SphereGeometry(0.13, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: "#5a1018", emissive: "#ff2030", emissiveIntensity: 0 }));
  beacon.add(dome);
  const spin = new THREE.SpotLight("#ff2a3a", 0, 14, 0.5, 0.6, 1.5);
  const target = new THREE.Object3D(); target.position.set(1, -0.6, 0);
  beacon.add(spin, target); spin.target = target;
  add(beacon);
  alarms[key] = { dome, spin, target, on: false };
}

function deskStation(x0, x1, z0, z1, chair) {
  // Steel desk with a monitor pair, keyboard and a chair.
  block(x0, x1, z0, z1, 0.72, 0.77, M.steelTop, { round: 0.02 });
  for (const [x, z] of [[x0 + 0.06, z0 + 0.06], [x1 - 0.06, z0 + 0.06], [x0 + 0.06, z1 - 0.06], [x1 - 0.06, z1 - 0.06]]) block(x - 0.03, x + 0.03, z - 0.03, z + 0.03, 0, 0.72, M.metalDark);
  block(x0 + 0.05, x1 - 0.05, z0 + 0.04, z0 + 0.08, 0.3, 0.72, M.metalDark);
  const mon = [];
  const cx = (x0 + x1) / 2;
  for (const dx of (x1 - x0 > 3 ? [-1.1, -0.36, 0.36, 1.1] : [-0.36, 0.36])) {
    const sx = cx + dx;
    block(sx - 0.04, sx + 0.04, z0 + 0.17, z0 + 0.23, 0.77, 0.98, M.metalDark);
    block(sx - 0.33, sx + 0.33, z0 + 0.16, z0 + 0.2, 0.92, 1.3, M.metalDark, { round: 0.015 });
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.34), new THREE.MeshBasicMaterial({ color: "#0b1622", toneMapped: false }));
    scr.position.set(sx, 1.11, z0 + 0.205);
    add(scr);
    mon.push(scr);
  }
  block(cx - 0.3, cx + 0.3, z0 + 0.42, z0 + 0.6, 0.77, 0.79, M.chair);
  if (chair) chairAt(chair[0], chair[1]);
  return mon;
}
function chairAt(x, z, facing = Math.PI) {
  const g = new THREE.Group();
  g.position.set(x, 0, z);
  g.rotation.y = facing;
  const part = (w, h, d, px, py, pz, mat) => { const m = new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 2, Math.min(w, h, d) / 3), mat); m.position.set(px, py, pz); m.castShadow = true; m.receiveShadow = true; g.add(m); };
  part(0.48, 0.07, 0.46, 0, 0.47, 0, M.chair);
  part(0.46, 0.5, 0.06, 0, 0.78, -0.24, M.chair);
  part(0.05, 0.42, 0.05, 0, 0.24, 0, M.metal);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.03, 0.04), M.metal);
    leg.position.set(Math.cos(a) * 0.14, 0.05, Math.sin(a) * 0.14); leg.rotation.y = -a; g.add(leg);
  }
  add(g);
}

const monitors = {};
function buildFurniture() {
  // INTEL CENTER
  monitors["Market Analyst"] = deskStation(1.6, 3.9, 1.9, 3.0, [2.75, 3.95]);
  monitors["News Analyst"] = deskStation(5.1, 7.4, 1.9, 3.0, [6.25, 3.95]);
  monitors["Sentiment Analyst"] = deskStation(8.6, 10.9, 1.9, 3.0, [9.75, 3.95]);
  monitors["Fundamentals Analyst"] = deskStation(2.2, 4.4, 7.1, 8.2, [3.3, 8.85]);
  for (let z = 5.8; z < 10.4; z += 0.95) {   // filing cabinets
    block(0.05, 0.75, z, z + 0.88, 0, 1.35, M.metal, { round: 0.02 });
    for (let d = 0; d < 3; d++) block(0.75, 0.77, z + 0.34, z + 0.54, 0.25 + d * 0.42, 0.29 + d * 0.42, M.metalDark);
  }
  for (let x = 8.4; x < 11.4; x += 0.95) block(x, x + 0.88, 7.3, 8.7, 0, 2.2, M.rack, { round: 0.02 });   // archive servers
  // radar console
  block(5.5, 7.2, 7.6, 9.3, 0, 0.85, M.desk, { round: 0.04 });
  screens.radar = makeScreen(1.3, 1.3, 256, (ctx, w, h, s) => {
    ctx.fillStyle = "#021612"; ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = "rgba(57,217,138,0.4)"; ctx.lineWidth = 2;
    for (const r of [0.15, 0.3, 0.45]) { ctx.beginPath(); ctx.arc(w / 2, h / 2, r * w, 0, 7); ctx.stroke(); }
    if (ctx.createConicGradient) {
      const g = ctx.createConicGradient(s.a || 0, w / 2, h / 2);
      g.addColorStop(0, "rgba(57,217,138,0.75)"); g.addColorStop(0.15, "rgba(57,217,138,0)"); g.addColorStop(1, "rgba(57,217,138,0)");
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(w / 2, h / 2, w * 0.46, 0, 7); ctx.fill();
    }
    for (const [bx, by] of s.blips || []) { ctx.fillStyle = "#b7ffd9"; ctx.beginPath(); ctx.arc(bx * w, by * h, 3, 0, 7); ctx.fill(); }
  });
  screens.radar.state.blips = [[0.62, 0.35], [0.3, 0.6], [0.7, 0.68]];
  screens.radar.plane.rotation.x = -Math.PI / 2;
  screens.radar.plane.position.set(6.35, 0.86, 8.45);
  add(screens.radar.plane);
  let radarTick = 0;
  animated.push((t, dt) => { radarTick += dt; if (radarTick > 1 / 24) { radarTick = 0; screens.radar.state.a = t * 1.6; screens.radar.redraw(); } });

  // WAR ROOM: map table
  block(14.4, 18.6, 3.8, 7.0, 0, 0.82, M.desk, { round: 0.05 });
  screens.map = makeScreen(3.9, 2.9, 512, drawMap);
  screens.map.plane.rotation.x = -Math.PI / 2;
  screens.map.plane.position.set(16.5, 0.83, 5.4);
  add(screens.map.plane);
  const mapLight = new THREE.PointLight("#6fe0d2", 3, 4, 2); mapLight.position.set(16.5, 1.4, 5.4); add(mapLight);

  // OPS CENTER: long plotting desk and server racks
  monitors["Trader"] = deskStation(23.0, 28.2, 2.3, 3.5, [25.6, 4.5]);
  for (let z = 5.0; z < 10.2; z += 1.0) block(28.75, 29.85, z, z + 0.92, 0, 2.3, M.rack, { round: 0.02 });

  // TACTICAL REVIEW: holo table with light columns
  const holoBase = mesh(new THREE.CylinderGeometry(1.85, 2.0, 0.82, 40), M.desk, 6.5, 0.41, 16.5);
  holoBase.castShadow = true;
  const holoTop = mesh(new THREE.CircleGeometry(1.75, 48), new THREE.MeshBasicMaterial({ color: "#2b2160", toneMapped: false }), 6.5, 0.825, 16.5, { cast: false });
  holoTop.rotation.x = -Math.PI / 2;
  const bars = [-0.8, 0, 0.8].map((dx) => {
    const b = mesh(new THREE.BoxGeometry(0.4, 1, 0.4), new THREE.MeshBasicMaterial({ color: "#a28bff", transparent: true, opacity: 0.55, toneMapped: false, depthWrite: false }), 6.5 + dx, 0.83, 16.5, { cast: false, receive: false });
    b.scale.y = 0.05;
    return b;
  });
  screens.holoBars = bars;
  const holoLight = new THREE.PointLight("#8f7cff", 4, 5, 2); holoLight.position.set(6.5, 1.6, 16.5); add(holoLight);
  animated.push((t) => bars.forEach((b, i) => { b.material.opacity = 0.4 + 0.2 * Math.sin(t * 2 + i); b.position.y = 0.83 + b.scale.y / 2; }));

  // COMMANDER HQ: wooden desk, chair, rug, flags
  block(19.2, 24.8, 15.0, 16.3, 0.74, 0.8, M.wood, { round: 0.02 });
  block(19.3, 19.6, 15.05, 16.25, 0, 0.74, M.wood); block(24.4, 24.7, 15.05, 16.25, 0, 0.74, M.wood);
  block(19.6, 24.4, 16.1, 16.2, 0.2, 0.74, M.wood);
  const rug = mesh(new THREE.PlaneGeometry(7, 5), new THREE.MeshStandardMaterial({ color: "#3a1d22", roughness: 1 }), 22, 0.006, 16.4, { cast: false });
  rug.rotation.x = -Math.PI / 2;
  chairAt(22, 13.55, 0);
  for (const [x, color] of [[18.4, "#2e5a99"], [25.8, "#a8843f"]]) flag(x, 12.4, color);
}

function flag(x, z, color) {
  mesh(new THREE.CylinderGeometry(0.025, 0.025, 2.6, 10), M.metal, x, 1.3, z);
  mesh(new THREE.SphereGeometry(0.05, 10, 8), M.gold, x, 2.62, z);
  mesh(new THREE.CylinderGeometry(0.18, 0.22, 0.08, 16), M.metalDark, x, 0.04, z);
  const geo = new THREE.PlaneGeometry(1.1, 0.7, 14, 6);
  mesh(geo, new THREE.MeshStandardMaterial({ color, roughness: 0.8, side: THREE.DoubleSide }), x + 0.57, 2.15, z);
  const base = geo.attributes.position.array.slice();
  animated.push((t) => {
    const p = geo.attributes.position.array;
    for (let i = 0; i < p.length; i += 3) p[i + 2] = Math.sin(base[i] * 5 - t * 3 + x) * 0.07 * ((base[i] + 0.55) / 1.1);
    geo.attributes.position.needsUpdate = true;
    geo.computeVertexNormals();
  });
}

function buildScreens() {
  screens.intel = makeScreen(5.4, 1.7, 1024, drawIntel);
  screenFrame(screens.intel, 6.25, 2.1, 0.06, 0, 5.4, 1.7);
  screens.war = makeScreen(4.6, 1.5, 1024, drawWar);
  screenFrame(screens.war, 16.5, 2.15, 0.06, 0, 4.6, 1.5);
  screens.ops = makeScreen(5.0, 1.6, 1024, drawOps);
  screenFrame(screens.ops, 25.4, 2.1, 0.06, 0, 5.0, 1.6);
  screens.risk = makeScreen(5.0, 1.6, 1024, drawRisk);
  screenFrame(screens.risk, 0.06, 2.1, 16.5, Math.PI / 2, 5.0, 1.6);
  // HQ: a free-standing display on the right, turned toward the room.
  screens.hq = makeScreen(3.2, 1.3, 1024, drawHQ);
  mesh(new THREE.BoxGeometry(0.12, 1.4, 0.12), M.metalDark, 27.9, 0.7, 19.4);
  mesh(new THREE.BoxGeometry(0.7, 0.05, 0.5), M.metalDark, 27.9, 0.025, 19.4);
  screenFrame(screens.hq, 27.9, 2.05, 19.4, 0.55, 3.2, 1.3);

  // The stamp the general brings down (an HTML overlay pinned above the desk).
  const anchor = document.createElement("div");
  anchor.className = "anchor3d center";
  const div = document.createElement("div");
  div.className = "stamp3d";
  anchor.appendChild(div);
  stampObj = new CSS2DObject(anchor);
  stampEl = div;
  stampObj.position.set(22, 3.7, 15.2);
  scene.add(stampObj);
}

// ------------------------------------------------------------------ soldiers
let G;   // shared soldier geometry, built once
function soldierGeo() {
  G = {
    thigh: new THREE.CapsuleGeometry(0.085, 0.3, 4, 10),
    shin: new THREE.CapsuleGeometry(0.075, 0.32, 4, 10),
    boot: new RoundedBoxGeometry(0.15, 0.1, 0.27, 2, 0.04),
    torso: new RoundedBoxGeometry(0.42, 0.56, 0.26, 3, 0.09),
    upperArm: new THREE.CapsuleGeometry(0.06, 0.24, 4, 10),
    foreArm: new THREE.CapsuleGeometry(0.055, 0.22, 4, 10),
    hand: new THREE.SphereGeometry(0.055, 10, 8),
    head: new THREE.SphereGeometry(0.115, 20, 16),
    neck: new THREE.CylinderGeometry(0.05, 0.055, 0.08, 10),
    belt: new THREE.BoxGeometry(0.44, 0.06, 0.28),
    helmet: new THREE.SphereGeometry(0.135, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2),
    capTop: new THREE.CylinderGeometry(0.125, 0.12, 0.08, 18),
    brim: new THREE.BoxGeometry(0.16, 0.015, 0.1),
    peakTop: new THREE.CylinderGeometry(0.15, 0.12, 0.07, 20),
    beret: new THREE.SphereGeometry(0.13, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2.4),
    pocket: new THREE.BoxGeometry(0.1, 0.08, 0.02),
    folder: new THREE.BoxGeometry(0.24, 0.3, 0.03),
    star: new THREE.OctahedronGeometry(0.025),
    bar: new THREE.BoxGeometry(0.14, 0.03, 0.02),
  };
}

class Soldier {
  constructor(spec, opts = {}) {
    this.root = new THREE.Group();
    const uni = new THREE.MeshStandardMaterial({ color: spec.uniform, roughness: 0.85 });
    const uniDark = new THREE.MeshStandardMaterial({ color: new THREE.Color(spec.uniform).multiplyScalar(0.65), roughness: 0.85 });
    const skin = new THREE.MeshStandardMaterial({ color: spec.skin, roughness: 0.55 });
    this.materials = [uni, uniDark, skin];
    const part = (geo, mat, parent, x, y, z) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; parent.add(m); return m; };

    this.hips = new THREE.Group(); this.hips.position.y = 0.93; this.root.add(this.hips);
    this.legs = [-1, 1].map((side) => {
      const hip = new THREE.Group(); hip.position.set(side * 0.11, 0, 0); this.hips.add(hip);
      part(G.thigh, M.trousers, hip, 0, -0.22, 0);
      const knee = new THREE.Group(); knee.position.set(0, -0.45, 0); hip.add(knee);
      part(G.shin, M.trousers, knee, 0, -0.2, 0);
      part(G.boot, M.boot, knee, 0, -0.43, 0.05);
      return { hip, knee };
    });
    this.chest = new THREE.Group(); this.hips.add(this.chest);
    part(G.belt, M.belt, this.chest, 0, 0.03, 0);
    part(G.torso, uni, this.chest, 0, 0.3, 0);
    part(G.pocket, uniDark, this.chest, -0.11, 0.42, 0.135);
    part(G.pocket, uniDark, this.chest, 0.11, 0.42, 0.135);
    if (spec.rank === "general") for (const dx of [-0.08, 0, 0.08]) part(G.star, M.gold, this.chest, dx, 0.5, 0.135);
    if (spec.rank === "officer") part(G.bar, M.gold, this.chest, 0, 0.5, 0.135);
    part(G.neck, skin, this.chest, 0, 0.61, 0);
    this.head = new THREE.Group(); this.head.position.set(0, 0.74, 0); this.chest.add(this.head);
    part(G.head, skin, this.head, 0, 0, 0);
    const hatColor = spec.rank === "general" ? "#16243d" : spec.rank === "officer" ? "#5e4a24" : new THREE.Color(spec.uniform).multiplyScalar(0.55);
    const hat = new THREE.MeshStandardMaterial({ color: hatColor, roughness: 0.7 });
    this.materials.push(hat);
    if (spec.hat === "helmet") part(G.helmet, hat, this.head, 0, 0.02, 0);
    else if (spec.hat === "peak") {
      part(G.peakTop, hat, this.head, 0, 0.11, -0.01); part(G.brim, M.belt, this.head, 0, 0.075, 0.11);
      if (spec.rank === "general") part(G.bar, M.gold, this.head, 0, 0.11, 0.14);
    } else if (spec.hat === "beret") { part(G.beret, hat, this.head, -0.02, 0.05, 0).rotation.z = 0.25; }
    else { part(G.capTop, hat, this.head, 0, 0.09, 0); part(G.brim, hat, this.head, 0, 0.06, 0.11); }
    this.arms = [-1, 1].map((side) => {
      const shoulder = new THREE.Group(); shoulder.position.set(side * 0.27, 0.5, 0); this.chest.add(shoulder);
      part(G.upperArm, uni, shoulder, 0, -0.15, 0);
      const elbow = new THREE.Group(); elbow.position.set(0, -0.31, 0); shoulder.add(elbow);
      part(G.foreArm, uni, elbow, 0, -0.14, 0);
      part(G.hand, skin, elbow, 0, -0.3, 0);
      return { shoulder, elbow };
    });
    if (opts.courier) part(G.folder, M.folder, this.arms[1].elbow, 0.02, -0.3, 0.1).rotation.x = 0.2;
    this.courier = !!opts.courier;
    this.pose = "stand";
    this.mode = "idle";
    this.phase = Math.random() * 10;
  }
  update(t, dt, moving) {
    const p = this.phase + t;
    let hipsY = 0.93, chestTilt = 0, headNod = 0;
    const legs = [[0, 0], [0, 0]];
    let arms = [[0, 0, 0], [0, 0, 0]];   // shoulder x, shoulder z, elbow x
    if (moving) {
      const s = Math.sin(p * 9);
      legs[0] = [s * 0.55, Math.max(0, -s) * 0.7]; legs[1] = [-s * 0.55, Math.max(0, s) * 0.7];
      hipsY = 0.93 + Math.abs(Math.cos(p * 9)) * 0.03;
      arms = [[-s * 0.45, 0.05, -0.25], [s * 0.45, -0.05, -0.25]];
    } else if (this.pose === "sit") {
      hipsY = 0.52; legs[0] = [-1.5, 1.5]; legs[1] = [-1.5, 1.5]; chestTilt = 0.08;
      if (this.mode === "working") {
        const k = Math.sin(p * 18) * 0.06;
        arms = [[-0.9 + k, 0.12, -0.75], [-0.9 - k, -0.12, -0.75]];
        headNod = 0.12 + Math.sin(p * 1.3) * 0.04;
      } else arms = [[-0.35, 0.08, -0.9], [-0.35, -0.08, -0.9]];
    } else if (this.mode === "working") {   // standing and arguing
      const g = Math.sin(p * 2.6);
      arms = [[-0.3 + g * 0.25, 0.15, -0.9 + g * 0.3], [-0.15, -0.1, -0.4]];
      headNod = Math.sin(p * 4) * 0.06; chestTilt = 0.05 + Math.sin(p * 1.7) * 0.03;
    } else {
      hipsY = 0.93 + Math.sin(p * 1.6) * 0.012;
      arms = [[0.02, 0.06, -0.08], [0.02, -0.06, -0.08]];
      headNod = Math.sin(p * 0.7) * 0.05;
    }
    if (this.courier) arms[1] = [-0.6, -0.05, -1.3];
    const k = Math.min(1, dt * 10);
    const ease = (obj, key, v) => { obj[key] += (v - obj[key]) * k; };
    ease(this.hips.position, "y", hipsY);
    ease(this.chest.rotation, "x", chestTilt);
    ease(this.head.rotation, "x", headNod);
    this.legs.forEach((l, i) => { ease(l.hip.rotation, "x", legs[i][0]); ease(l.knee.rotation, "x", legs[i][1]); });
    this.arms.forEach((a, i) => { ease(a.shoulder.rotation, "x", arms[i][0]); ease(a.shoulder.rotation, "z", arms[i][1]); ease(a.elbow.rotation, "x", arms[i][2]); });
  }
  fade(off) {
    for (const m of this.materials) { m.transparent = off; m.opacity = off ? 0.25 : 1; }
  }
}

// An agent: a soldier with a name tag, a speech bubble and a walking path.
class Actor {
  constructor(name, spec) {
    this.name = name;
    this.spec = spec;
    this.soldier = new Soldier(spec);
    this.root = this.soldier.root;
    [this.x, this.z] = spec.home;
    this.root.position.set(this.x, 0, this.z);
    this.faceToward(spec.look[0], spec.look[1], true);
    add(this.root);
    this.path = [];
    const tag = document.createElement("div");
    tag.innerHTML = `<i></i>${spec.code}`;
    tag.title = `${name} · ${ROOMS[spec.room].name}`;
    this.tagEl = tag;
    const tagObj = new CSS2DObject(tag);
    tagObj.position.set(0, 2.1, 0);
    this.root.add(tagObj);
    const anchor = document.createElement("div");
    anchor.className = "anchor3d";
    this.bubbleEl = document.createElement("div");
    this.bubbleEl.className = "bubble3d";
    anchor.appendChild(this.bubbleEl);
    const bubble = new CSS2DObject(anchor);
    bubble.position.set(0, 2.35, 0);
    this.root.add(bubble);
    this.setStatus("idle");
  }
  faceToward(x, z, instant) {
    this.targetYaw = Math.atan2(x - this.x, z - this.z);
    if (instant) this.root.rotation.y = this.targetYaw;
  }
  walkTo(points, done) {
    this.soldier.pose = "stand";
    this.path = points.map((p) => p.slice());
    this.onArrive = done;
  }
  goToPost(then) {
    this.walkTo([...(this.spec.via || []), this.spec.spot], () => {
      this.faceToward(...this.spec.look);
      if (this.spec.seated) this.soldier.pose = "sit";
      if (then) then();
    });
  }
  step(t, dt) {
    let moving = false;
    if (this.path.length) {
      const [tx, tz] = this.path[0];
      const dx = tx - this.x, dz = tz - this.z, dist = Math.hypot(dx, dz), move = WALK * dt;
      if (dist > 0.01) this.faceToward(tx, tz);
      if (dist <= move) {
        this.x = tx; this.z = tz; this.path.shift();
        if (!this.path.length && this.onArrive) { const cb = this.onArrive; this.onArrive = null; cb(); }
      } else { this.x += (dx / dist) * move; this.z += (dz / dist) * move; moving = true; }
    }
    let dy = this.targetYaw - this.root.rotation.y;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.root.rotation.y += dy * Math.min(1, dt * 8);
    this.root.position.set(this.x, 0, this.z);
    this.soldier.update(t, dt, moving);
  }
  setStatus(status) {
    this.status = status;
    this.soldier.mode = status;
    this.tagEl.className = `tag3d ${status}`;
    this.soldier.fade(status === "off");
  }
  say(text, kind = "talk", ms = 4000) {
    this.bubbleEl.className = `bubble3d show ${kind}`;
    this.bubbleEl.textContent = text;
    clearTimeout(this.hushTimer);
    if (ms) this.hushTimer = setTimeout(() => this.hush(), ms);
  }
  hush() { this.bubbleEl.className = "bubble3d"; }
}

const actors = {};
const couriers = new Set();
function sendCourier(routeKey) {
  const route = ROUTES[routeKey];
  if (!route) return;
  const spec = { uniform: "#4b5b6e", skin: ["#e0b48f", "#8d5a3b", "#c99a74"][couriers.size % 3], hat: "cap" };
  const s = new Soldier(spec, { courier: true });
  const c = { soldier: s, x: route[0][0], z: route[0][1], path: route.slice(1).map((p) => p.slice()) };
  s.root.position.set(c.x, 0, c.z);
  add(s.root);
  couriers.add(c);
}
function stepCourier(c, t, dt) {
  const [tx, tz] = c.path[0];
  const dx = tx - c.x, dz = tz - c.z, dist = Math.hypot(dx, dz), move = WALK * 1.25 * dt;
  if (dist > 0.01) c.soldier.root.rotation.y = Math.atan2(dx, dz);
  if (dist <= move) { c.x = tx; c.z = tz; c.path.shift(); } else { c.x += (dx / dist) * move; c.z += (dz / dist) * move; }
  c.soldier.root.position.set(c.x, 0, c.z);
  c.soldier.update(t, dt, true);
  if (!c.path.length) { scene.remove(c.soldier.root); couriers.delete(c); }
}

// ---------------------------------------------------------- run → scene
let log = () => {}, onDecision = () => {};
let warRound = 0;

function setMonitors(agent, mode) {
  const color = { off: "#0b1622", on: "#2a8fd6", busy: "#58c9ff", done: "#1f9e66" }[mode];
  for (const m of monitors[agent] || []) { m.material.color.set(color); m.userData.mode = mode; }
}
function setAlarm(room, on) { if (alarms[room]) alarms[room].on = on; }

function reset() {
  for (const a of Object.values(actors)) {
    a.hush(); a.path = []; a.soldier.pose = "stand";
    [a.x, a.z] = a.spec.home;
    a.root.position.set(a.x, 0, a.z);
    a.faceToward(...a.spec.look, true);
    a.setStatus("idle");
  }
  for (const c of couriers) scene.remove(c.soldier.root);
  couriers.clear();
  Object.keys(monitors).forEach((k) => setMonitors(k, "off"));
  Object.keys(alarms).forEach((k) => setAlarm(k, false));
  Object.assign(screens.intel.state, { ticker: "", lines: [] }); screens.intel.redraw();
  Object.assign(screens.war.state, { side: null, status: "STANDBY" }); screens.war.redraw();
  Object.assign(screens.ops.state, { ticker: "", levels: null, status: "AWAITING PLAN" }); screens.ops.redraw();
  Object.assign(screens.risk.state, { turns: {}, active: null }); screens.risk.redraw();
  Object.assign(screens.hq.state, { rating: null, status: "AWAITING ORDERS" }); screens.hq.redraw();
  screens.holoBars.forEach((b) => (b.scale.y = 0.05));
  stampEl.className = "stamp3d";
  warRound = 0;
}

const clean = (s) => String(s || "").replace(/^#+.*$/gm, "").replace(/\*\*[^*]+\*\*:?/g, "").replace(/[#*_`>|]/g, "").replace(/\s+/g, " ").trim();
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
function snippet(outputs) {
  const v = outputs && Object.values(outputs).find((s) => typeof s === "string" && s.trim());
  return v ? clean(v) : "";
}

// Entry / stop / take-profit read from the decision. Labelled fields win
// ("**Entry Price**: 189.5"), then the labelled line's stated price, then prose.
function levels(textIn) {
  const t = String(textIn || "");
  const NUM = "([\\d,]+(?:\\.\\d+)?)";
  const cl = (v) => (v ? v.replace(/,/g, "") : null);
  const first = (...res) => { for (const re of res) { const m = t.match(re); if (m) return cl(m[1]); } return null; };
  const lineOf = (label) => { const m = t.match(new RegExp(`\\*\\*${label}\\*\\*\\s*:?([^\\n]*)`, "i")); return m ? m[1] : ""; };
  const priceIn = (line, preferred) => {
    if (!line) return null;
    const pick = line.match(new RegExp(`(?:${preferred})\\s*\\$?\\s?${NUM}`, "i"));
    if (pick) return cl(pick[1]);
    const range = line.match(/\$\s?([\d.]+)\s*[–-]\s*\$?\s?([\d.]+)/);
    if (range) return `${range[1]}–${range[2]}`;
    const any = line.match(new RegExp(`\\$\\s?${NUM}`));
    return any ? cl(any[1]) : null;
  };
  const entry = first(new RegExp(`\\*\\*Entry Price\\*\\*\\s*:\\s*\\$?${NUM}`, "i"))
    || priceIn(lineOf("Entry"), "specifically|limit(?: order)?(?: at| near)?|entry (?:at|near)|buy (?:at|near)|around|near")
    || first(new RegExp(`(?:enter|entry|buy)\\s+(?:at|near|around)\\s*\\$\\s?${NUM}`, "i"));
  const stop = first(new RegExp(`\\*\\*Stop[- ]?Loss\\*\\*\\s*:\\s*\\$?${NUM}`, "i"),
    new RegExp(`stop(?:[- ]loss)?\\s*(?:at|of|is|:|=)\\s*\\$\\s?${NUM}`, "i"),
    new RegExp(`stop[^$\\n]{0,40}?\\$\\s?${NUM}`, "i"));
  let tp = first(new RegExp(`\\*\\*(?:Price Target|Take[- ]Profit|Target)\\*\\*\\s*:\\s*\\$?${NUM}`, "i"),
    new RegExp(`(?:take[- ]profit|price target|profit target|target price)[^$\\n]{0,40}?\\$\\s?${NUM}`, "i"));
  if (!tp) {
    const zone = t.match(/\$\s?([\d.]+)\s*[–-]\s*\$?\s?([\d.]+)[^.\n]{0,40}(?:overhead supply|resistance|target)/i);
    if (zone) tp = `${zone[1]}–${zone[2]}`;
  }
  return { entry, stop, tp };
}

function handle(e) {
  const a = actors[e.agent];
  const room = ROOM_OF[e.agent];
  switch (e.type) {
    case "run_started": {
      reset();
      const onDuty = new Set([...(e.analysts || []), "Memory Log", "Bull Researcher", "Bear Researcher", "Research Manager",
        "Trader", "Aggressive Analyst", "Conservative Analyst", "Neutral Analyst", "Portfolio Manager"]);
      for (const [name, actor] of Object.entries(actors)) if (!onDuty.has(name)) actor.setStatus("off");
      screens.intel.state.ticker = `${e.ticker} · ${e.trade_date}`; screens.intel.redraw();
      screens.ops.state.ticker = e.ticker; screens.ops.redraw();
      log("HQ", `Operation ${e.ticker} (${e.trade_date}) is go. Models ${e.models.quick} / ${e.models.deep}.`, "sys");
      break;
    }
    case "agent_working":
      if (!a) break;
      a.setStatus("working");
      a.goToPost(() => setMonitors(e.agent, "on"));
      follow(room);
      if (e.agent === "Bull Researcher") Object.assign(screens.war.state, { side: "bull", status: `ROUND ${++warRound} · BULL HAS THE FLOOR` });
      if (e.agent === "Bear Researcher") Object.assign(screens.war.state, { side: "bear", status: `ROUND ${warRound || 1} · BEAR HAS THE FLOOR` });
      if (e.agent === "Research Manager") Object.assign(screens.war.state, { side: null, status: "COLONEL RULING…" });
      if (room === "WAR") screens.war.redraw();
      if (room === "TAC") { screens.risk.state.active = AGENTS[e.agent].code; screens.risk.redraw(); }
      if (e.agent === "Trader") { screens.ops.state.status = "PLOTTING OPERATION…"; screens.ops.redraw(); }
      if (e.agent === "Portfolio Manager") { screens.hq.state.status = "DECIDING…"; screens.hq.redraw(); }
      log(room, `${e.agent} on station.`);
      break;
    case "agent_thinking":
      if (a && !a.bubbleEl.classList.contains("show")) a.say("…", "think", 2500);
      break;
    case "agent_tools":
      setMonitors(e.agent, "busy");
      break;
    case "tool_call":
      if (a) a.say(`📡 ${e.tool}`, "tool", 2600);
      if (room === "INTEL") { screens.intel.state.lines.push(`» ${e.tool}`); screens.intel.redraw(); }
      log(room, `${e.agent} » ${e.tool}`, "tool");
      break;
    case "message":
      if (a) a.say(clip(clean(e.text), 150), "talk", 5000);
      log(room, `${e.agent}: ${e.text}`, "msg");
      break;
    case "agent_done": {
      if (!a) break;
      a.setStatus("done");
      setMonitors(e.agent, "done");
      const said = snippet(e.outputs);
      if (said) a.say(clip(said, 170), room === "WAR" || room === "TAC" ? "debate" : "talk", 6500);
      if (room === "TAC") {
        const code = AGENTS[e.agent].code;
        const turns = screens.risk.state.turns;
        turns[code] = (turns[code] || 0) + 1;
        screens.risk.redraw();
        screens.holoBars[["AGGR", "CONS", "NEUT"].indexOf(code)].scale.y = Math.min(1.4, 0.35 + turns[code] * 0.45);
      }
      if (e.agent === "Research Manager") { screens.war.state.status = "PLAN FILED → OPS"; screens.war.redraw(); }
      if (HANDOFF[e.agent]) sendCourier(HANDOFF[e.agent]);
      log(room, `${e.agent} reports in.${said ? " " + said.slice(0, 220) : ""}`, "done");
      break;
    }
    case "agent_error":
      if (a) a.setStatus("error");
      setAlarm(room, true);
      log(room, `${e.agent}: ${e.error}`, "err");
      break;
    case "decision": {
      follow("HQ");
      const rating = String(e.rating || "").toUpperCase();
      const lv = levels(e.text);
      screens.hq.state.rating = rating; screens.hq.redraw();
      screens.ops.state.levels = lv; screens.ops.redraw();
      stampEl.textContent = rating;
      stampEl.className = `stamp3d r-${rating.toLowerCase()}`;
      requestAnimationFrame(() => stampEl.classList.add("down"));
      if (actors["Portfolio Manager"]) actors["Portfolio Manager"].say(`ORDER: ${rating}`, "order", 9000);
      log("HQ", `Decision: ${rating}.`, "decision");
      onDecision({ rating, levels: lv, text: e.text });
      break;
    }
    case "run_finished":
      log("HQ", "Operation complete. Stand down.", "sys");
      for (const actor of Object.values(actors)) if (actor.status !== "off") actor.setStatus("done");
      break;
    case "run_failed":
      Object.keys(alarms).forEach((k) => setAlarm(k, true));
      log("HQ", `Operation aborted: ${e.error}`, "err");
      break;
  }
}

// ---------------------------------------------------------------- render
const DIR = new THREE.Vector3(26, 21, 31).normalize();
let fly = null;           // camera flight in progress
let autoCam = false;      // follow the active room
let lastAuto = 0;

function overviewPose() {
  const target = new THREE.Vector3(14.2, 0.6, 11.2);
  // Fit the base's width to the view: narrow screens pull the camera back.
  const fov = THREE.MathUtils.degToRad(camera.fov);
  const dist = Math.max(20 / (Math.tan(fov / 2) * camera.aspect), 13 / Math.tan(fov / 2)) * 0.9;
  return { target, pos: target.clone().addScaledVector(DIR, dist) };
}
function roomPose(key) {
  const r = ROOMS[key];
  const target = new THREE.Vector3((r.x0 + r.x1) / 2, 0.9, (r.z0 + r.z1) / 2);
  const fov = THREE.MathUtils.degToRad(camera.fov);
  const span = Math.max(r.x1 - r.x0, r.z1 - r.z0) * 0.62 + 1.5;
  const dist = Math.max(span / (Math.tan(fov / 2) * camera.aspect), (span * 0.7) / Math.tan(fov / 2));
  return { target, pos: target.clone().addScaledVector(DIR, dist) };
}
function flyTo(view, instant = false) {
  const to = view === "overview" ? overviewPose() : roomPose(view);
  if (instant) { camera.position.copy(to.pos); controls.target.copy(to.target); controls.update(); fly = null; return; }
  fly = { t: 0, fromPos: camera.position.clone(), fromTarget: controls.target.clone(), ...to };
}
function stepFly(dt) {
  if (!fly) return;
  fly.t = Math.min(1, fly.t + dt / 1.4);
  const k = fly.t < 0.5 ? 4 * fly.t ** 3 : 1 - (-2 * fly.t + 2) ** 3 / 2;
  camera.position.lerpVectors(fly.fromPos, fly.pos, k);
  controls.target.lerpVectors(fly.fromTarget, fly.target, k);
  if (fly.t >= 1) fly = null;
}
function follow(room) {
  if (!autoCam || !room) return;
  const now = performance.now();
  if (now - lastAuto < 2500 && autoCam.room === room) return;
  lastAuto = now;
  autoCam = { room };
  flyTo(room);
}

function mount(container, opts = {}) {
  log = opts.log || log;
  onDecision = opts.onDecision || onDecision;

  const probe = document.createElement("canvas");
  if (!(probe.getContext("webgl2") || probe.getContext("webgl"))) {
    container.innerHTML = '<p class="nogl">This view needs WebGL, which this browser has turned off. The radio log still follows the run.</p>';
    return;
  }

  scene = new THREE.Scene();
  scene.background = new THREE.Color("#04070c");
  scene.fog = new THREE.Fog("#04070c", 60, 120);
  camera = new THREE.PerspectiveCamera(32, 16 / 10, 0.5, 220);
  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.2;
  container.appendChild(renderer.domElement);
  labels = new CSS2DRenderer();
  labels.domElement.className = "labels3d";
  container.appendChild(labels.domElement);

  mats();
  soldierGeo();
  // Light: a cold fill, a key from the front that throws the shadows, a blue rim.
  add(new THREE.HemisphereLight("#cfe0ff", "#2a2420", 1.1));
  const key = new THREE.DirectionalLight("#fff4e6", 2.4);
  key.position.set(34, 30, 30);
  key.target.position.set(15, 0, 11);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  Object.assign(key.shadow.camera, { left: -24, right: 24, top: 20, bottom: -20, near: 5, far: 90 });
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.03;
  add(key); add(key.target);
  const rim = new THREE.DirectionalLight("#4f7dff", 0.35);
  rim.position.set(-10, 12, -8);
  add(rim);

  buildShell();
  buildFurniture();
  buildScreens();
  for (const [name, spec] of Object.entries(AGENTS)) actors[name] = new Actor(name, spec);

  controls = new OrbitControls(camera, labels.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 10;
  controls.maxDistance = 120;
  controls.maxPolarAngle = Math.PI * 0.46;
  controls.minPolarAngle = Math.PI * 0.1;
  controls.minAzimuthAngle = -0.2;
  controls.maxAzimuthAngle = Math.PI / 2 + 0.2;
  controls.screenSpacePanning = true;
  controls.addEventListener("start", () => { fly = null; });

  composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(new UnrealBloomPass(new THREE.Vector2(1, 1), 0.55, 0.5, 0.82));
  composer.addPass(new OutputPass());

  let framed = false;
  const resize = () => {
    const w = container.clientWidth, h = container.clientHeight;
    if (!w || !h) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
    composer.setSize(w, h);
    labels.setSize(w, h);
    if (!framed) { flyTo("overview", true); framed = true; }
  };
  new ResizeObserver(resize).observe(container);
  resize();

  reset();
  clock = new THREE.Clock();
  const loop = () => {
    const dt = Math.min(0.05, clock.getDelta());
    const t = clock.elapsedTime;
    if (!document.hidden) {
      for (const a of Object.values(actors)) a.step(t, dt);
      for (const c of [...couriers]) stepCourier(c, t, dt);
      for (const fn of animated) fn(t, dt);
      for (const al of Object.values(alarms)) {
        al.dome.material.emissiveIntensity = al.on ? 2.5 + Math.sin(t * 12) * 1.5 : 0;
        al.spin.intensity = al.on ? 40 : 0;
        if (al.on) al.target.position.set(Math.cos(t * 5), -0.6, Math.sin(t * 5));
      }
      for (const list of Object.values(monitors)) for (const m of list) if (m.userData.mode === "busy") m.material.color.set(Math.sin(t * 20) > 0 ? "#58c9ff" : "#2a8fd6");
      stepFly(dt);
      controls.update();
      composer.render();
      labels.render(scene, camera);
    }
    requestAnimationFrame(loop);
  };
  loop();
}

export const Bunker = {
  mount, handle, reset, levels, AGENTS, ROOMS, ROOM_OF,
  view: (key) => flyTo(key),
  resetView: () => flyTo("overview"),
  setAutoCam: (on) => { autoCam = on ? { room: null } : false; if (!on) flyTo("overview"); },
};
window.Bunker = Bunker;
