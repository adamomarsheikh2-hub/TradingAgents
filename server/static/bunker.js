// The command bunker: an isometric cutaway of the base, one room per team, one
// soldier per agent. Bunker.handle(event) animates the scene from the run's
// event stream (the same events the server streams live and the replay feeds).
(function () {
  "use strict";

  const NS = "http://www.w3.org/2000/svg";
  const S = 16;                 // pixels per world unit
  const C = Math.cos(Math.PI / 6);
  const W = 30, D = 22, H = 6;  // bunker footprint and wall height, in world units
  const OX = D * C * S + 24, OY = H * S + 34;
  const VIEW_W = Math.ceil(OX + W * C * S + 24);
  const VIEW_H = Math.ceil(OY + (W + D) * 0.5 * S + 3 * S + 16);
  const WALK_SPEED = 5;         // world units per second

  const iso = (x, y, z = 0) => [(x - y) * C * S + OX, (x + y) * 0.5 * S - z * S + OY];
  const pts = (list) => list.map((p) => iso(...p).map((n) => n.toFixed(1)).join(",")).join(" ");

  function el(name, attrs = {}, parent) {
    const node = document.createElementNS(NS, name);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    if (parent) parent.appendChild(node);
    return node;
  }

  // ---------------------------------------------------------------- the base
  const ROOMS = {
    INTEL: { name: "INTEL CENTER", x0: 0, x1: 12, y0: 0, y1: 11, tint: "var(--floor-intel)" },
    WAR: { name: "WAR ROOM", x0: 12, x1: 21, y0: 0, y1: 11, tint: "var(--floor-war)" },
    OPS: { name: "OPS CENTER", x0: 21, x1: 30, y0: 0, y1: 11, tint: "var(--floor-ops)" },
    TAC: { name: "TACTICAL REVIEW", x0: 0, x1: 13, y0: 11, y1: 22, tint: "var(--floor-tac)" },
    HQ: { name: "COMMANDER HQ", x0: 13, x1: 30, y0: 11, y1: 22, tint: "var(--floor-hq)" },
  };

  // Doors in the partitions, and the routes couriers take between rooms.
  const DOORS = {
    "INTEL|WAR": [12, 8.6], "WAR|OPS": [21, 8.6], "OPS|HQ": [26.5, 11],
    "TAC|HQ": [13, 18.5], "INTEL|TAC": [6, 11], "WAR|HQ": [16.5, 11],
  };
  const ROUTES = {
    "INTEL>WAR": [[10.5, 10.4], DOORS["INTEL|WAR"], [13.4, 9.4]],
    "INTEL>HQ": [[6, 10.4], DOORS["INTEL|TAC"], [6, 12.2], [10.6, 13.2], [11.8, 18.5], DOORS["TAC|HQ"], [16.5, 19.5]],
    "WAR>OPS": [[19.6, 9.6], DOORS["WAR|OPS"], [22.6, 8.4]],
    "OPS>TAC": [[26.5, 9.6], DOORS["OPS|HQ"], [26, 12.8], [17, 12.8], DOORS["TAC|HQ"], [11, 20]],
    "TAC>HQ": [[11, 20.3], DOORS["TAC|HQ"], [17.5, 19.6]],
  };

  // Each agent: room, call sign, idle spot, duty spot, seated or standing, uniform.
  const AGENTS = {
    "Market Analyst": { room: "INTEL", code: "MKT", home: [3.2, 6.1], spot: [2.75, 4.1], seated: true, desk: 0, uniform: "#3b78c4", skin: "#e0b48f" },
    "News Analyst": { room: "INTEL", code: "NEWS", home: [5.5, 6.3], spot: [6.25, 4.1], seated: true, desk: 1, uniform: "#3b78c4", skin: "#8d5a3b" },
    "Sentiment Analyst": { room: "INTEL", code: "SENT", home: [8.4, 6.1], spot: [9.75, 4.1], seated: true, desk: 2, uniform: "#3b78c4", skin: "#c99a74" },
    "Fundamentals Analyst": { room: "INTEL", code: "FUND", home: [1.9, 9.9], spot: [3.3, 8.95], seated: true, desk: 3, uniform: "#3b78c4", skin: "#f1c7a3" },
    "Memory Log": { room: "INTEL", code: "ARCH", home: [7.9, 10.1], spot: [9.9, 10.25], seated: false, uniform: "#55657d", skin: "#b07d58" },
    "Bull Researcher": { room: "WAR", code: "BULL", home: [13.3, 9.8], spot: [14.6, 7.9], seated: false, uniform: "#3f9d6a", skin: "#d9a57f" },
    "Bear Researcher": { room: "WAR", code: "BEAR", home: [20.1, 9.8], spot: [18.4, 7.9], seated: false, uniform: "#c25b4a", skin: "#a26a48" },
    "Research Manager": { room: "WAR", code: "COL", home: [18.9, 2.2], spot: [16.5, 2.9], seated: false, uniform: "#a8843f", skin: "#e8bf9a", rank: "officer" },
    "Trader": { room: "OPS", code: "TRDR", home: [23.4, 8.4], spot: [25.6, 4.65], seated: true, desk: 4, uniform: "#2f8f8a", skin: "#c48d66" },
    "Aggressive Analyst": { room: "TAC", code: "AGGR", home: [2.0, 13.2], spot: [3.9, 18.8], seated: false, uniform: "#c4563d", skin: "#e2b089" },
    "Conservative Analyst": { room: "TAC", code: "CONS", home: [11.3, 13.2], via: [[10.6, 19.7]], spot: [6.5, 19.6], seated: false, uniform: "#5d8a68", skin: "#9c6644" },
    "Neutral Analyst": { room: "TAC", code: "NEUT", home: [11.6, 20.9], spot: [9.1, 18.8], seated: false, uniform: "#7b879c", skin: "#d6a684" },
    "Portfolio Manager": { room: "HQ", code: "GEN", home: [26.8, 19.6], via: [[25.6, 14.2]], spot: [22, 14.4], seated: false, uniform: "#24406b", skin: "#e4b896", rank: "general" },
  };

  // Where a finished agent's report goes next.
  const HANDOFF = {
    "Market Analyst": "INTEL>WAR", "News Analyst": "INTEL>WAR", "Sentiment Analyst": "INTEL>WAR",
    "Fundamentals Analyst": "INTEL>WAR", "Memory Log": "INTEL>HQ", "Research Manager": "WAR>OPS",
    "Trader": "OPS>TAC", "Neutral Analyst": "TAC>HQ",
  };

  // ------------------------------------------------------------- scene build
  let svg, layers, sortables = [], screens = {}, monitors = [], beacons = {}, stamp, actors = {};
  let needSort = true;

  function box(parent, x0, x1, y0, y1, z0, z1, cls, extra = {}) {
    const g = el("g", { class: cls }, parent);
    el("polygon", { class: "face-y", points: pts([[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]]) }, g);
    el("polygon", { class: "face-x", points: pts([[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]]) }, g);
    el("polygon", { class: "face-top", points: pts([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]) }, g);
    if (!extra.unsorted) sortables.push({ x0, x1, y0, y1, g });
    return g;
  }

  // A panel on a back wall: ``axis`` "x" lies on y=0 (reads left to right),
  // "y" on x=0 (reads front to back). Returns a group in panel-local pixels.
  function wallPanel(parent, axis, a0, a1, z0, z1, cls) {
    const g = el("g", { class: cls }, parent);
    let origin, m;
    if (axis === "x") { origin = iso(a0, 0, z1); m = [C, 0.5, 0, 1]; }
    else { origin = iso(0, a1, z1); m = [C, -0.5, 0, 1]; }
    g.setAttribute("transform", `matrix(${m.join(" ")} ${origin[0].toFixed(1)} ${origin[1].toFixed(1)})`);
    const w = (a1 - a0) * S, h = (z1 - z0) * S;
    el("rect", { x: 0, y: 0, width: w, height: h, rx: 3, class: "screen-bg" }, g);
    return { g, w, h };
  }

  function text(parent, x, y, str, cls, attrs = {}) {
    const t = el("text", { x, y, class: cls, ...attrs }, parent);
    t.textContent = str;
    return t;
  }

  function buildBase() {
    const L = layers;
    // Earth and the cutaway slab under the base.
    el("polygon", { class: "earth-y", points: pts([[0, D, 0], [W, D, 0], [W, D, -2.6], [0, D, -2.6]]) }, L.base);
    el("polygon", { class: "earth-x", points: pts([[W, 0, 0], [W, D, 0], [W, D, -2.6], [W, 0, -2.6]]) }, L.base);
    el("polygon", { class: "slab-y", points: pts([[0, D, 0], [W, D, 0], [W, D, -0.45], [0, D, -0.45]]) }, L.base);
    el("polygon", { class: "slab-x", points: pts([[W, 0, 0], [W, D, 0], [W, D, -0.45], [W, 0, -0.45]]) }, L.base);
    const [lx, ly] = iso(W * 0.42, D, -1.7);
    text(L.base, 0, 0, "SUBLEVEL 3 · TRADINGAGENTS COMMAND", "earth-label",
      { transform: `matrix(${C} 0.5 0 1 ${lx.toFixed(1)} ${ly.toFixed(1)})` });

    // Back walls with panel seams, a ceiling rail and room beacons.
    el("polygon", { class: "wall-left", points: pts([[0, 0, 0], [0, D, 0], [0, D, H], [0, 0, H]]) }, L.walls);
    el("polygon", { class: "wall-back", points: pts([[0, 0, 0], [W, 0, 0], [W, 0, H], [0, 0, H]]) }, L.walls);
    for (let x = 3; x < W; x += 3) el("polyline", { class: "seam", points: pts([[x, 0, 0], [x, 0, H]]) }, L.walls);
    for (let y = 3; y < D; y += 3) el("polyline", { class: "seam", points: pts([[0, y, 0], [0, y, H]]) }, L.walls);
    el("polyline", { class: "wall-cap", points: pts([[0, D, H], [0, 0, H], [W, 0, H]]) }, L.walls);
    el("polyline", { class: "rail", points: pts([[0, D, 0.35], [0, 0, 0.35], [W, 0, 0.35]]) }, L.walls);

    // Room floors with a tile grid and a pool of cold light.
    for (const [key, r] of Object.entries(ROOMS)) {
      el("polygon", { points: pts([[r.x0, r.y0, 0], [r.x1, r.y0, 0], [r.x1, r.y1, 0], [r.x0, r.y1, 0]]), fill: r.tint, class: "floor" }, L.floor);
      for (let x = r.x0 + 1; x < r.x1; x++) el("polyline", { class: "grid", points: pts([[x, r.y0, 0], [x, r.y1, 0]]) }, L.floor);
      for (let y = r.y0 + 1; y < r.y1; y++) el("polyline", { class: "grid", points: pts([[r.x0, y, 0], [r.x1, y, 0]]) }, L.floor);
      const [cx, cy] = iso((r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2);
      el("ellipse", { cx, cy, rx: (r.x1 - r.x0) * S * 0.62, ry: (r.y1 - r.y0) * S * 0.3, class: "light-pool" }, L.floor);
      const [nx, ny] = iso(r.x0 + 0.5, r.y1 - 0.4);
      text(L.floor, 0, 0, r.name, "room-label", { transform: `matrix(${C} 0.5 ${-C} 0.5 ${nx.toFixed(1)} ${ny.toFixed(1)})` });
      roomAlarm(key, r);
    }

    // Partitions: low walls with gaps for the doors.
    const wallSeg = (x0, x1, y0, y1) => box(L.scene, x0, x1, y0, y1, 0, 0.9, "partition");
    wallSeg(11.88, 12.12, 0, 7.6); wallSeg(11.88, 12.12, 9.6, 11);
    wallSeg(20.88, 21.12, 0, 7.6); wallSeg(20.88, 21.12, 9.6, 11);
    wallSeg(0, 5, 10.88, 11.12); wallSeg(7, 15.5, 10.88, 11.12); wallSeg(17.5, 25.5, 10.88, 11.12); wallSeg(27.5, 30, 10.88, 11.12);
    wallSeg(12.88, 13.12, 11, 17.5); wallSeg(12.88, 13.12, 19.5, 22);
  }

  function roomAlarm(key, r) {
    const [bx, by] = r.y0 === 0 ? iso((r.x0 + r.x1) / 2, 0.05, H - 0.4) : iso(0.05, (r.y0 + r.y1) / 2, H - 0.4);
    const g = el("g", { class: "beacon" }, layers.walls);
    if (key === "HQ") {   // HQ has no back wall of its own: a beacon on its corner post
      const [hx, hy] = iso(29.6, 11.4, 3.2);
      el("rect", { x: hx - 1.5, y: hy, width: 3, height: 3.2 * S, class: "post" }, layers.walls);
      el("circle", { cx: hx, cy: hy - 3, r: 4.5, class: "beacon-light" }, g);
    } else {
      el("circle", { cx: bx, cy: by, r: 4.5, class: "beacon-light" }, g);
    }
    beacons[key] = g;
  }

  function desk(x0, x1, y0, y1, chair) {
    box(layers.scene, x0, x1, y0, y1, 0, 0.78, "desk");
    // Monitor: a thin upright panel at the desk's back edge.
    const mx0 = (x0 + x1) / 2 - 0.7, mx1 = (x0 + x1) / 2 + 0.7;
    const mon = el("polygon", { class: "monitor", points: pts([[mx0, y0 + 0.25, 0.8], [mx1, y0 + 0.25, 0.8], [mx1, y0 + 0.25, 1.75], [mx0, y0 + 0.25, 1.75]]) }, layers.scene);
    sortables.push({ x0: mx0, x1: mx1, y0: y0 + 0.2, y1: y0 + 0.3, g: mon, after: true });
    monitors.push(mon);
    if (chair) box(layers.scene, chair[0] - 0.45, chair[0] + 0.45, chair[1] - 0.2, chair[1] + 0.35, 0, 0.5, "chair");
  }

  function buildFurniture() {
    const L = layers;
    // INTEL: three consoles on the back wall, the records desk, archive racks, radar.
    desk(1.6, 3.9, 1.9, 3.0, [2.75, 3.75]);
    desk(5.1, 7.4, 1.9, 3.0, [6.25, 3.75]);
    desk(8.6, 10.9, 1.9, 3.0, [9.75, 3.75]);
    desk(2.2, 4.4, 7.2, 8.2, [3.3, 8.6]);
    for (let y = 5.8; y < 10.5; y += 1.25) box(L.scene, 0.15, 1.05, y, y + 1.05, 0, 2.0, "cabinet");
    for (let x = 8.4; x < 11.4; x += 1.0) box(L.scene, x, x + 0.9, 7.4, 8.8, 0, 2.5, "rack");
    box(L.scene, 5.5, 7.2, 7.6, 9.3, 0, 0.85, "console");
    const radar = el("g", { transform: `matrix(${C} 0.5 ${-C} 0.5 ${iso(6.35, 8.45, 0.86).join(" ")})` }, L.scene);
    el("circle", { r: 13, class: "radar-disc" }, radar);
    el("circle", { r: 8, class: "radar-ring" }, radar);
    el("path", { d: "M0 0 L13 0 A13 13 0 0 0 9.2 -9.2 Z", class: "radar-sweep" }, radar);
    sortables.push({ x0: 5.5, x1: 7.2, y0: 7.6, y1: 9.3, g: radar, after: true });

    // WAR ROOM: the map table.
    box(L.scene, 14.4, 18.6, 3.8, 7.0, 0, 0.85, "map-table");
    const map = el("g", { transform: `matrix(${C} 0.5 ${-C} 0.5 ${iso(14.6, 4.0, 0.86).join(" ")})` }, L.scene);
    el("rect", { width: 3.8 * S, height: 2.8 * S, rx: 3, class: "map-top" }, map);
    el("path", { d: "M6 30 C 18 10, 30 40, 44 16 S 58 20, 60 8", class: "map-line" }, map);
    el("circle", { cx: 44, cy: 16, r: 3, class: "map-pin" }, map);
    sortables.push({ x0: 14.4, x1: 18.6, y0: 3.8, y1: 7.0, g: map, after: true });

    // OPS CENTER: the plotting desk and server racks.
    desk(23.0, 28.2, 2.4, 3.6, [25.6, 4.3]);
    for (let y = 5.0; y < 10.2; y += 1.0) box(L.scene, 28.7, 29.8, y, y + 0.9, 0, 2.5, "rack");

    // TACTICAL REVIEW: the holo table.
    box(L.scene, 4.6, 8.4, 14.6, 18.4, 0, 0.85, "holo-table");
    const holo = el("g", { transform: `matrix(${C} 0.5 ${-C} 0.5 ${iso(4.8, 14.8, 0.86).join(" ")})` }, L.scene);
    el("rect", { width: 3.4 * S, height: 3.4 * S, rx: 4, class: "holo-top" }, holo);
    for (let i = 0; i < 3; i++) el("rect", { x: 10 + i * 13, y: 34 - i * 8, width: 8, height: 12 + i * 8, class: "holo-bar", "data-i": i }, holo);
    sortables.push({ x0: 4.6, x1: 8.4, y0: 14.6, y1: 18.4, g: holo, after: true });

    // COMMANDER HQ: the general's desk and two flags.
    box(L.scene, 19.2, 24.8, 15.0, 16.4, 0, 0.82, "hq-desk");
    for (const [fx, fy, cls] of [[18.4, 12.6, "flag-a"], [25.8, 12.6, "flag-b"]]) {
      const g = el("g", {}, L.scene);
      const [px, py] = iso(fx, fy, 0);
      el("rect", { x: px - 0.8, y: py - 2.6 * S, width: 1.6, height: 2.6 * S, class: "flag-pole" }, g);
      el("path", { d: `M${px + 0.8} ${py - 2.55 * S} q 6 -3 12 0 t 12 0 v 11 q -6 -3 -12 0 t -12 0 z`, class: `flag ${cls}` }, g);
      sortables.push({ x0: fx - 0.1, x1: fx + 0.1, y0: fy - 0.1, y1: fy + 0.1, g });
    }
  }

  function buildScreens() {
    const L = layers;
    // INTEL feed
    let p = wallPanel(L.walls, "x", 1.4, 11.1, 2.4, 5.2, "screen");
    text(p.g, 8, 13, "SIGINT FEED", "scr-title");
    screens.intelTicker = text(p.g, p.w - 8, 13, "", "scr-title", { "text-anchor": "end" });
    el("path", { d: `M8 ${p.h - 10} L30 ${p.h - 18} L52 ${p.h - 14} L74 ${p.h - 26} L96 ${p.h - 22} L118 ${p.h - 32} L140 ${p.h - 24}`, class: "scr-line" }, p.g);
    screens.intelLines = [0, 1, 2].map((i) => text(p.g, 150, 24 + i * 9, "", "scr-small"));
    // WAR ROOM
    p = wallPanel(L.walls, "x", 12.8, 20.2, 2.6, 5.2, "screen");
    text(p.g, 8, 13, "DEBATE", "scr-title");
    screens.bull = text(p.g, 10, 27, "BULL ▲", "scr-big bull");
    screens.bear = text(p.g, p.w - 10, 27, "▼ BEAR", "scr-big bear", { "text-anchor": "end" });
    screens.warStatus = text(p.g, p.w / 2, p.h - 4, "STANDBY", "scr-small", { "text-anchor": "middle" });
    // OPS CENTER
    p = wallPanel(L.walls, "x", 21.8, 29.4, 2.4, 5.2, "screen");
    screens.opsTitle = text(p.g, 8, 13, "OPERATION —", "scr-title");
    screens.opsLevels = [0, 1, 2].map((i) => text(p.g, 10, 26 + i * 9.5, "", "scr-small"));
    screens.opsLines = el("g", {}, p.g);
    screens.opsSize = [p.w, p.h];
    // TACTICAL
    p = wallPanel(L.walls, "y", 12.2, 21.2, 2.4, 5.0, "screen");
    text(p.g, 8, 13, "RISK REVIEW", "scr-title");
    screens.risk = ["AGGR", "CONS", "NEUT"].map((code, i) => {
      text(p.g, 10 + i * 46, p.h - 6, code, "scr-small");
      return el("rect", { x: 10 + i * 46, y: p.h - 14, width: 34, height: 0, class: "scr-bar" }, p.g);
    });
    screens.riskBase = p.h - 14;
    // COMMANDER HQ: a display standing on HQ's right side, facing the room.
    box(L.scene, 29.35, 29.65, 16.7, 17.3, 0, 1.0, "partition");
    const hq = el("g", { class: "screen hq" }, L.scene);
    const o = iso(29.5, 20.6, 3.7);
    hq.setAttribute("transform", `matrix(${C} -0.5 0 1 ${o[0].toFixed(1)} ${o[1].toFixed(1)})`);
    const hw = 7.2 * S, hh = 2.7 * S;
    el("rect", { x: 0, y: 0, width: hw, height: hh, rx: 3, class: "screen-bg" }, hq);
    text(hq, 8, 13, "COMMAND DECISION", "scr-title");
    screens.rating = text(hq, hw / 2, 32, "AWAITING ORDERS", "scr-rating", { "text-anchor": "middle" });
    sortables.push({ x0: 29.4, x1: 29.6, y0: 13.4, y1: 20.6, g: hq });

    // The stamp the general brings down on the decision.
    const [sx, sy] = iso(23, 17.5, 1.5);
    const holder = el("g", { transform: `translate(${sx.toFixed(1)} ${sy.toFixed(1)}) rotate(-12)` }, layers.overlay);
    stamp = el("g", { class: "stamp" }, holder);
    el("rect", { x: -62, y: -20, width: 124, height: 40, rx: 5, class: "stamp-box" }, stamp);
    stamp.label = text(stamp, 0, 9, "", "stamp-text", { "text-anchor": "middle" });
  }

  // ------------------------------------------------------------------ actors
  function soldier(spec, opts = {}) {
    const g = el("g", { class: "soldier" });
    const body = el("g", { class: "body" }, g);
    el("ellipse", { cx: 0, cy: 0, rx: 7, ry: 3, class: "shadow" }, g);
    g.insertBefore(g.lastChild, body);
    const legs = el("g", { class: "legs" }, body);
    el("rect", { x: -4.6, y: -12, width: 3.8, height: 12, rx: 1.4, class: "leg leg-l" }, legs);
    el("rect", { x: 0.8, y: -12, width: 3.8, height: 12, rx: 1.4, class: "leg leg-r" }, legs);
    const upper = el("g", { class: "upper" }, body);
    el("rect", { x: -8.4, y: -23, width: 2.8, height: 10.5, rx: 1.4, fill: spec.uniform, class: "arm arm-l" }, upper);
    el("rect", { x: 5.6, y: -23, width: 2.8, height: 10.5, rx: 1.4, fill: spec.uniform, class: "arm arm-r" }, upper);
    el("rect", { x: -6.2, y: -24.5, width: 12.4, height: 13.5, rx: 3.2, fill: spec.uniform, class: "torso" }, upper);
    el("rect", { x: -6.2, y: -13.4, width: 12.4, height: 2, class: "belt" }, upper);
    if (spec.rank === "general") {
      for (const dx of [-3.2, 0, 3.2]) el("path", { d: `M${dx} -21.5 l1 2 h2.1 l-1.7 1.3 .7 2.1 -2.1 -1.3 -2.1 1.3 .7 -2.1 -1.7 -1.3 h2.1z`, class: "star" }, upper);
    } else if (spec.rank === "officer") {
      el("rect", { x: -4.6, y: -21.6, width: 9.2, height: 2, class: "star" }, upper);
    } else if (!opts.courier) {
      el("rect", { x: 1.2, y: -21.8, width: 3.6, height: 2.6, rx: 0.6, class: "patch" }, upper);
    }
    if (opts.courier) el("rect", { x: 3.6, y: -18, width: 8, height: 10, rx: 1, class: "folder" }, upper);
    el("circle", { cx: 0, cy: -29.5, r: 5.2, fill: spec.skin, class: "head" }, upper);
    const hatColor = spec.rank === "general" ? "#16294a" : spec.rank === "officer" ? "#6d5426" : "#1f2b3b";
    el("path", { d: "M-5.8 -31 a5.8 4.6 0 0 1 11.6 0 v1 h-11.6z", fill: hatColor, class: "hat" }, upper);
    el("rect", { x: -6.6, y: -31, width: 13.2, height: 1.6, rx: 0.8, fill: hatColor, class: "brim" }, upper);
    return g;
  }

  class Actor {
    constructor(name, spec) {
      this.name = name;
      this.spec = spec;
      [this.x, this.y] = spec.home;
      this.path = [];
      this.g = soldier(spec);
      this.g.dataset.agent = name;
      this.g.classList.add(`room-${spec.room.toLowerCase()}`);
      const title = el("title", {}, this.g);
      title.textContent = `${name} · ${ROOMS[spec.room].name}`;
      layers.scene.appendChild(this.g);
      this.sort = { x0: 0, x1: 0, y0: 0, y1: 0, g: this.g, actor: this };
      sortables.push(this.sort);
      this.tag = el("g", { class: "tag" }, layers.overlay);
      el("rect", { x: -13, y: -8, width: 26, height: 10, rx: 2, class: "tag-bg" }, this.tag);
      text(this.tag, 0, -0.6, spec.code, "tag-text", { "text-anchor": "middle" });
      this.dot = el("circle", { cx: 16, cy: -3, r: 2.4, class: "tag-dot" }, this.tag);
      this.bubble = null;
      this.place();
    }
    place() {
      const [sx, sy] = iso(this.x, this.y);
      const seat = this.g.classList.contains("seated") ? 5 : 0;
      this.g.setAttribute("transform", `translate(${sx.toFixed(1)} ${(sy + 0).toFixed(1)})`);
      this.tag.setAttribute("transform", `translate(${sx.toFixed(1)} ${(sy - 40 + seat).toFixed(1)})`);
      if (this.bubble) this.bubble.setAttribute("transform", `translate(${sx.toFixed(1)} ${(sy - 52 + seat).toFixed(1)})`);
      Object.assign(this.sort, { x0: this.x - 0.3, x1: this.x + 0.3, y0: this.y - 0.3, y1: this.y + 0.3 });
      needSort = true;
    }
    walkTo(points, done) {
      this.g.classList.remove("seated");
      this.path = points.map((p) => p.slice());
      this.onArrive = done;
      this.g.classList.toggle("walking", this.path.length > 0);
    }
    step(dt) {
      if (!this.path.length) return;
      const [tx, ty] = this.path[0];
      const dx = tx - this.x, dy = ty - this.y, dist = Math.hypot(dx, dy);
      const move = WALK_SPEED * dt;
      if (dist <= move) {
        [this.x, this.y] = [tx, ty];
        this.path.shift();
        if (!this.path.length) {
          this.g.classList.remove("walking");
          const cb = this.onArrive;
          this.onArrive = null;
          if (cb) cb();
        }
      } else {
        this.x += (dx / dist) * move;
        this.y += (dy / dist) * move;
      }
      this.place();
    }
    setStatus(status) {
      this.g.classList.remove("idle", "working", "done", "error", "off");
      this.g.classList.add(status);
      this.tag.setAttribute("class", `tag ${status}`);
    }
    say(lines, kind = "talk", ms = 4000) {
      this.hush();
      const b = el("g", {}, layers.overlay);
      const inner = el("g", { class: `bubble ${kind}` }, b);
      const width = Math.max(26, Math.max(...lines.map((l) => l.length)) * 4.75 + 12);
      const height = lines.length * 10 + 7;
      el("rect", { x: -width / 2, y: -height, width, height, rx: 4, class: "bubble-bg" }, inner);
      el("path", { d: "M-4 0 L0 6 L4 0 Z", class: "bubble-bg" }, inner);
      lines.forEach((line, i) => text(inner, 0, -height + 11 + i * 10, line, "bubble-text", { "text-anchor": "middle" }));
      this.bubble = b;
      this.place();
      clearTimeout(this.hushTimer);
      if (ms) this.hushTimer = setTimeout(() => this.hush(), ms);
    }
    hush() {
      if (this.bubble) this.bubble.remove();
      this.bubble = null;
    }
    goToPost(then) {
      this.walkTo([...(this.spec.via || []), this.spec.spot], () => {
        if (this.spec.seated) { this.g.classList.add("seated"); this.place(); }
        if (then) then();
      });
    }
  }

  function wrap(str, width = 34, maxLines = 3) {
    const words = String(str).replace(/[#*_`>|]/g, "").replace(/\s+/g, " ").trim().split(" ");
    const lines = [];
    let line = "";
    for (const w of words) {
      if ((line + " " + w).trim().length > width) {
        lines.push(line.trim());
        line = w;
        if (lines.length === maxLines) break;
      } else line += " " + w;
    }
    if (lines.length < maxLines && line.trim()) lines.push(line.trim());
    if (lines.length === maxLines && words.join(" ").length > lines.join(" ").length + 2) {
      lines[maxLines - 1] = lines[maxLines - 1].slice(0, width - 1) + "…";
    }
    return lines.length ? lines : ["…"];
  }

  // Couriers carry a finished report along a route, then leave.
  const couriers = new Set();
  function sendCourier(routeKey) {
    const route = ROUTES[routeKey];
    if (!route) return;
    const spec = { uniform: "#4b5b73", skin: ["#e0b48f", "#8d5a3b", "#c99a74"][couriers.size % 3], room: routeKey.split(">")[0] };
    const g = soldier(spec, { courier: true });
    g.classList.add("courier", "walking");
    layers.scene.appendChild(g);
    const c = { x: route[0][0], y: route[0][1], path: route.slice(1).map((p) => p.slice()), g };
    c.sort = { x0: 0, x1: 0, y0: 0, y1: 0, g };
    sortables.push(c.sort);
    couriers.add(c);
    placeCourier(c);
  }
  function placeCourier(c) {
    const [sx, sy] = iso(c.x, c.y);
    c.g.setAttribute("transform", `translate(${sx.toFixed(1)} ${sy.toFixed(1)})`);
    Object.assign(c.sort, { x0: c.x - 0.3, x1: c.x + 0.3, y0: c.y - 0.3, y1: c.y + 0.3 });
    needSort = true;
  }
  function stepCourier(c, dt) {
    const [tx, ty] = c.path[0];
    const dx = tx - c.x, dy = ty - c.y, dist = Math.hypot(dx, dy), move = WALK_SPEED * 1.15 * dt;
    if (dist <= move) { [c.x, c.y] = [tx, ty]; c.path.shift(); } else { c.x += (dx / dist) * move; c.y += (dy / dist) * move; }
    placeCourier(c);
    if (!c.path.length) {
      c.g.classList.add("leaving");
      couriers.delete(c);
      setTimeout(() => { c.g.remove(); sortables = sortables.filter((s) => s !== c.sort); }, 600);
    }
  }

  // Painter's order for an isometric scene: A is drawn before B when A lies
  // wholly behind B on either floor axis.
  function behind(a, b) {
    if (a.x1 <= b.x0 + 1e-6) return true;
    if (b.x1 <= a.x0 + 1e-6) return false;
    if (a.y1 <= b.y0 + 1e-6) return true;
    if (b.y1 <= a.y0 + 1e-6) return false;
    // Overlapping footprints: a table's top decoration goes after the table,
    // and anything else by its front corner.
    if (a.after !== b.after) return !!b.after;
    return a.x1 + a.y1 < b.x1 + b.y1;
  }
  function sortScene() {
    const list = sortables.filter((s) => s.g.isConnected);
    const n = list.length, visited = new Array(n).fill(0), order = [];
    const visit = (i) => {
      if (visited[i]) return;
      visited[i] = 1;
      for (let j = 0; j < n; j++) if (j !== i && behind(list[j], list[i])) visit(j);
      order.push(list[i]);
    };
    for (let i = 0; i < n; i++) visit(i);
    for (const s of order) layers.scene.appendChild(s.g);
    needSort = false;
  }

  let last = performance.now();
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    for (const a of Object.values(actors)) a.step(dt);
    for (const c of [...couriers]) stepCourier(c, dt);
    if (needSort) sortScene();
    requestAnimationFrame(frame);
  }

  // ------------------------------------------------------------ run → scene
  const ROOM_OF = Object.fromEntries(Object.entries(AGENTS).map(([n, s]) => [n, s.room]));
  let log = () => {}, onDecision = () => {};
  let riskTurns = { AGGR: 0, CONS: 0, NEUT: 0 }, warRound = 0;

  function reset() {
    for (const a of Object.values(actors)) {
      a.hush();
      a.path = [];
      a.g.classList.remove("seated", "walking");
      [a.x, a.y] = a.spec.home;
      a.setStatus("idle");
      a.place();
    }
    for (const c of couriers) c.g.remove();
    couriers.clear();
    sortables = sortables.filter((s) => s.g.isConnected);
    monitors.forEach((m) => m.setAttribute("class", "monitor"));
    Object.values(beacons).forEach((b) => b.classList.remove("on"));
    screens.intelTicker.textContent = "";
    screens.intelLines.forEach((t) => (t.textContent = ""));
    screens.warStatus.textContent = "STANDBY";
    screens.bull.classList.remove("lit"); screens.bear.classList.remove("lit");
    screens.opsTitle.textContent = "OPERATION —";
    screens.opsLevels.forEach((t) => (t.textContent = ""));
    screens.opsLines.innerHTML = "";
    screens.rating.textContent = "AWAITING ORDERS";
    screens.rating.setAttribute("class", "scr-rating");
    screens.risk.forEach((r) => { r.setAttribute("height", 0); r.setAttribute("y", screens.riskBase); });
    stamp.classList.remove("down");
    riskTurns = { AGGR: 0, CONS: 0, NEUT: 0 };
    warRound = 0;
  }

  function monitorOf(agent, cls) {
    const i = AGENTS[agent] && AGENTS[agent].desk;
    if (i !== undefined && monitors[i]) monitors[i].setAttribute("class", `monitor ${cls}`);
  }

  function snippet(outputs) {
    const v = outputs && Object.values(outputs).find((s) => typeof s === "string" && s.trim());
    return v ? v.replace(/^#+.*$/gm, "").replace(/\*\*[^*]+\*\*:?/g, "").trim() : "";
  }

  // Entry / stop / take-profit read from the decision. Labelled fields win
  // ("**Entry Price**: 189.5"), then the labelled line's stated price, then prose.
  function levels(textIn) {
    const t = String(textIn || "");
    const NUM = "([\\d,]+(?:\\.\\d+)?)";
    const clean = (v) => (v ? v.replace(/,/g, "") : null);
    const first = (...res) => { for (const re of res) { const m = t.match(re); if (m) return clean(m[1]); } return null; };
    const lineOf = (label) => { const m = t.match(new RegExp(`\\*\\*${label}\\*\\*\\s*:?([^\\n]*)`, "i")); return m ? m[1] : ""; };
    const priceIn = (line, preferred) => {
      if (!line) return null;
      const pick = line.match(new RegExp(`(?:${preferred})\\s*\\$?\\s?${NUM}`, "i"));
      if (pick) return clean(pick[1]);
      const range = line.match(/\$\s?([\d.]+)\s*[–-]\s*\$?\s?([\d.]+)/);
      if (range) return `${range[1]}–${range[2]}`;
      const any = line.match(new RegExp(`\\$\\s?${NUM}`));
      return any ? clean(any[1]) : null;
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

  function drawOpsLevels(lv) {
    const [w, h] = screens.opsSize;
    screens.opsLines.innerHTML = "";
    const vals = [["TP", lv.tp, "tp"], ["ENTRY", lv.entry, "entry"], ["STOP", lv.stop, "stop"]].filter((v) => v[1]);
    vals.forEach(([label, v, cls], i) => {
      const y = 24 + i * 11;
      el("line", { x1: w * 0.52, x2: w - 8, y1: y, y2: y, class: `lvl ${cls}` }, screens.opsLines);
      text(screens.opsLines, w - 8, y - 2, `${label} ${v}`, `scr-small lvl-text ${cls}`, { "text-anchor": "end" });
    });
  }

  function handle(e) {
    const a = actors[e.agent];
    const room = ROOM_OF[e.agent];
    switch (e.type) {
      case "run_started": {
        reset();
        const onDuty = new Set([...(e.analysts || []), "Memory Log", "Bull Researcher", "Bear Researcher",
          "Research Manager", "Trader", "Aggressive Analyst", "Conservative Analyst", "Neutral Analyst", "Portfolio Manager"]);
        for (const [name, actor] of Object.entries(actors)) if (!onDuty.has(name)) actor.setStatus("off");
        screens.intelTicker.textContent = `${e.ticker} · ${e.trade_date}`;
        screens.opsTitle.textContent = `OPERATION ${e.ticker}`;
        log("HQ", `Operation ${e.ticker} (${e.trade_date}) is go. Models ${e.models.quick} / ${e.models.deep}.`, "sys");
        break;
      }
      case "agent_working":
        if (!a) break;
        a.setStatus("working");
        a.goToPost(() => monitorOf(e.agent, "on"));
        if (e.agent === "Research Manager") screens.warStatus.textContent = "COLONEL RULING…";
        if (e.agent === "Bull Researcher") { screens.bull.classList.add("lit"); screens.bear.classList.remove("lit"); screens.warStatus.textContent = `ROUND ${++warRound} · BULL`; }
        if (e.agent === "Bear Researcher") { screens.bear.classList.add("lit"); screens.bull.classList.remove("lit"); screens.warStatus.textContent = `ROUND ${warRound || 1} · BEAR`; }
        if (e.agent === "Portfolio Manager") screens.rating.textContent = "DECIDING…";
        log(room, `${e.agent} on station.`);
        break;
      case "agent_thinking":
        if (a && !a.bubble) a.say(["…"], "think", 2500);
        break;
      case "agent_tools":
        monitorOf(e.agent, "on busy");
        break;
      case "tool_call":
        if (a) a.say([`📡 ${e.tool}`], "tool", 2600);
        if (room === "INTEL") {
          const lines = screens.intelLines;
          for (let i = 0; i < lines.length - 1; i++) lines[i].textContent = lines[i + 1].textContent;
          lines[lines.length - 1].textContent = `» ${e.tool}`;
        }
        log(room, `${e.agent} » ${e.tool}`, "tool");
        break;
      case "message":
        if (a) a.say(wrap(e.text, 36, 3), "talk", 4500);
        log(room, `${e.agent}: ${e.text}`, "msg");
        break;
      case "agent_done": {
        if (!a) break;
        a.setStatus("done");
        monitorOf(e.agent, "done");
        const said = snippet(e.outputs);
        if (said) a.say(wrap(said, 36, 3), room === "WAR" || room === "TAC" ? "debate" : "talk", 6000);
        if (room === "TAC") {
          const code = AGENTS[e.agent].code;
          riskTurns[code] += 1;
          const i = ["AGGR", "CONS", "NEUT"].indexOf(code);
          const hgt = Math.min(30, 10 + riskTurns[code] * 10);
          screens.risk[i].setAttribute("height", hgt);
          screens.risk[i].setAttribute("y", screens.riskBase - hgt + 8);
        }
        if (e.agent === "Research Manager") screens.warStatus.textContent = "PLAN FILED → OPS";
        if (HANDOFF[e.agent]) sendCourier(HANDOFF[e.agent]);
        log(room, `${e.agent} reports in.${said ? " " + said.slice(0, 220) : ""}`, "done");
        break;
      }
      case "agent_error":
        if (a) a.setStatus("error");
        if (beacons[room]) beacons[room].classList.add("on");
        log(room, `${e.agent}: ${e.error}`, "err");
        break;
      case "decision": {
        const rating = String(e.rating || "").toUpperCase();
        const lv = levels(e.text);
        screens.rating.textContent = rating;
        screens.rating.setAttribute("class", `scr-rating r-${rating.toLowerCase()}`);
        stamp.label.textContent = rating;
        stamp.setAttribute("class", `stamp r-${rating.toLowerCase()}`);
        requestAnimationFrame(() => stamp.classList.add("down"));
        screens.opsLevels[0].textContent = lv.entry ? `ENTRY ${lv.entry}` : "ENTRY —";
        screens.opsLevels[1].textContent = lv.stop ? `STOP  ${lv.stop}` : "STOP  —";
        screens.opsLevels[2].textContent = lv.tp ? `TP    ${lv.tp}` : "TP    —";
        drawOpsLevels(lv);
        const gen = actors["Portfolio Manager"];
        if (gen) gen.say([`ORDER: ${rating}`], "order", 8000);
        log("HQ", `Decision: ${rating}.`, "decision");
        onDecision({ rating, levels: lv, text: e.text });
        break;
      }
      case "run_finished":
        log("HQ", "Operation complete. Stand down.", "sys");
        for (const actor of Object.values(actors)) if (!actor.g.classList.contains("off")) actor.setStatus("done");
        break;
      case "run_failed":
        Object.values(beacons).forEach((b) => b.classList.add("on"));
        log("HQ", `Operation aborted: ${e.error}`, "err");
        break;
    }
  }

  function mount(container, opts = {}) {
    log = opts.log || log;
    onDecision = opts.onDecision || onDecision;
    svg = el("svg", { viewBox: `0 0 ${VIEW_W} ${VIEW_H}`, class: "bunker", role: "img", "aria-label": "Command bunker: each room is a team, each soldier an agent" });
    const defs = el("defs", {}, svg);
    const grad = el("radialGradient", { id: "pool" }, defs);
    el("stop", { offset: "0%", "stop-color": "#6fc6ff", "stop-opacity": "0.22" }, grad);
    el("stop", { offset: "100%", "stop-color": "#6fc6ff", "stop-opacity": "0" }, grad);
    layers = Object.fromEntries(["base", "walls", "floor", "scene", "overlay"].map((k) => [k, el("g", { class: `layer-${k}` }, svg)]));
    container.appendChild(svg);
    buildBase();
    buildFurniture();
    buildScreens();
    for (const [name, spec] of Object.entries(AGENTS)) actors[name] = new Actor(name, spec);
    reset();
    requestAnimationFrame(frame);
  }

  window.Bunker = { mount, handle, reset, levels, AGENTS, ROOMS, ROOM_OF };
})();
