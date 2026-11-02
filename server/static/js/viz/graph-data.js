// What the graph shows, built from app state: teams, agents, tools, tickers
// and decisions as hubs; every data pull and agent note as a dot.
import { state, agentsOf, focusRun } from "../store.js";
import { TEAMS, AGENTS } from "../catalog.js";

const RATING_COLOR = { BUY: "#3ddc97", OVERWEIGHT: "#3ddc97", HOLD: "#f5b546", REVIEW: "#f5b546", UNDERWEIGHT: "#ff5c6c", SELL: "#ff5c6c" };

export function buildGraph() {
  const nodes = [], links = [];
  const add = (n) => nodes.push(n);
  const link = (s, t, o = {}) => links.push({ s, t, ...o });

  TEAMS.forEach((team, i) => {
    add({ id: `team:${team.key}`, kind: "team", label: team.name.toUpperCase(), color: "#c9d6e6", mass: 4 });
    if (i) link(`team:${TEAMS[i - 1].key}`, `team:${team.key}`, { len: 120, k: 0.02 });
  });

  const runs = [focusRun(), ...Object.values(state.details)].filter(Boolean);
  const seen = new Set();
  const live = agentsOf(focusRun());
  for (const a of AGENTS) {
    add({ id: `agent:${a.name}`, kind: "agent", label: a.code, color: a.color, mass: 2, agent: a.name,
      pulse: live[a.name]?.status === "working", detail: `${a.name} · ${live[a.name]?.status || "idle"}`,
      scale: 1 + Math.min(0.8, (live[a.name]?.tools.length || 0) / 14) });
    link(`team:${a.team}`, `agent:${a.name}`, { len: 46, k: 0.06 });
  }

  for (const run of runs) {
    if (seen.has(run.id)) continue;
    seen.add(run.id);
    const tk = `ticker:${run.ticker}`;
    if (!nodes.some((n) => n.id === tk)) {
      add({ id: tk, kind: "ticker", label: run.ticker, color: "#e6edf5", mass: 3, detail: `${run.ticker} · ${run.trade_date}` });
      link(tk, "team:analysts", { len: 140, k: 0.01, faint: true });
    }
    for (const e of run.events || []) {
      if (e.type === "tool_call") {
        const tool = `tool:${e.tool}`;
        if (!nodes.some((n) => n.id === tool)) {
          add({ id: tool, kind: "tool", label: e.tool.replace(/^get_/, ""), color: "#7f93ad", mass: 1.4, near: `agent:${e.agent}`, detail: e.tool });
        }
        if (!links.some((l) => l.s === `agent:${e.agent}` && l.t === tool)) link(`agent:${e.agent}`, tool, { len: 70, k: 0.03 });
        const meta = AGENTS.find((a) => a.name === e.agent);
        add({ id: `pull:${run.id}:${e.seq}`, kind: "pull", color: meta?.color || "#9fb4cc", near: tool, mass: 0.35,
          detail: `${e.tool} ${Object.values(e.args || {}).join(" ").slice(0, 30)}` });
        link(tool, `pull:${run.id}:${e.seq}`, { len: 16, k: 0.09, faint: true });
      } else if (e.type === "message" || e.type === "agent_done") {
        const meta = AGENTS.find((a) => a.name === e.agent);
        if (!meta) continue;
        add({ id: `note:${run.id}:${e.seq}`, kind: "note", color: meta.color, near: `agent:${e.agent}`, mass: 0.35,
          detail: `${meta.code} ${e.type === "agent_done" ? "report filed" : "note"}` });
        link(`agent:${e.agent}`, `note:${run.id}:${e.seq}`, { len: 20, k: 0.07, faint: true });
      }
    }
  }

  for (const d of state.decisions) {
    const R = String(d.rating || "").toUpperCase();
    const id = `decision:${d.id}`;
    add({ id, kind: "decision", label: `${R} ${d.ticker}`, color: RATING_COLOR[R] || "#f5b546", mass: 1.6, detail: `${R} · ${d.ticker} · ${d.trade_date}` });
    link(id, `ticker:${d.ticker}`, { len: 40, k: 0.05 });
    link(id, "agent:Portfolio Manager", { len: 90, k: 0.015, faint: true });
    if (!nodes.some((n) => n.id === `ticker:${d.ticker}`)) add({ id: `ticker:${d.ticker}`, kind: "ticker", label: d.ticker, color: "#e6edf5", mass: 3 });
  }
  return { nodes, links };
}
