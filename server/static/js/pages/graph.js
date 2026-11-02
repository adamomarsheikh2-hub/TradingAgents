// Graph: the whole desk as an Obsidian-style vault of linked dots.
import { state, focusRun } from "../store.js";
import { AGENTS } from "../catalog.js";
import { esc } from "../format.js";

export const title = "Graph";

export function render() {
  const run = focusRun();
  const pulls = Object.values(state.details).reduce((n, r) => n + (r.events || []).filter((e) => e.type === "tool_call").length, 0);
  const tools = new Set(Object.values(state.details).flatMap((r) => (r.events || []).filter((e) => e.type === "tool_call").map((e) => e.tool)));
  return `<section class="graph-shell">
    <div class="viz graph-full" data-viz="graph" data-key="main"></div>
    <div class="graph-hud">
      <div class="hud-title">// knowledge graph</div>
      <div class="hud-stats">
        <div><b>${AGENTS.length}</b><span>agents</span></div>
        <div><b>${tools.size}</b><span>tools</span></div>
        <div><b>${pulls}</b><span>data pulls</span></div>
        <div><b>${state.decisions.length}</b><span>decisions</span></div>
      </div>
      <ul class="hud-legend">
        <li><i style="background:#c9d6e6"></i>team</li>
        <li><i style="background:#38bdf8"></i>agent (colour = role)</li>
        <li><i style="background:#7f93ad"></i>tool</li>
        <li><i class="sm" style="background:#a78bfa"></i>data pull / note</li>
        <li><i style="background:#3ddc97"></i>decision</li>
      </ul>
      <div class="hud-hint">drag · scroll to zoom · click an agent${run ? ` · run ${esc(run.ticker)}` : ""}</div>
    </div>
  </section>`;
}
