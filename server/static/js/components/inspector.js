// The inspector: click an agent to see what it is doing now, why, what it
// found, where its work goes next, and what is on its screen.
import { state, focusRun, agentsOf } from "../store.js";
import { esc, clock, duration, md, plain, clip } from "../format.js";
import { status } from "../ui.js";

export function render() {
  const name = state.selectedAgent;
  if (!name) return "";
  const a = agentsOf(focusRun())[name];
  if (!a) return "";
  const now = a.status === "working" ? (plain(a.lastText) || "On station")
    : a.status === "done" ? `Finished at ${clock(a.ended)} after ${duration(a.ended - a.started)}.`
    : a.status === "error" ? `Stuck: ${a.error || "the run failed while it was working."}`
    : a.status === "off" ? "Not part of this run." : "Waiting for its turn.";
  const found = Object.entries(a.outputs).filter(([, v]) => typeof v === "string" && v.trim())
    .map(([k, v]) => `**${k.replace(/_/g, " ")}**\n${v}`).join("\n\n");
  const lastMsg = a.messages.length ? a.messages[a.messages.length - 1] : null;

  return `<aside class="inspector" style="--c:${a.color}" role="dialog" aria-label="${esc(a.name)}">
    <header class="insp-head">
      <div><span class="code">${esc(a.code)}</span><h2>${esc(a.name)}</h2></div>
      ${status(a.status)}
      <button class="icon-btn" data-action="close-inspector" aria-label="Close">✕</button>
    </header>
    <div class="insp-body">
      <section><h5>Now</h5><p class="insp-now">${esc(now)}</p></section>
      <section><h5>Why</h5><p>${esc(a.role)}</p></section>
      <section><h5>Found</h5>${found ? `<div class="prose small">${md(found)}</div>` : `<p class="muted">Nothing filed yet.</p>`}</section>
      <section><h5>Next step</h5><p>${esc(a.next)}</p></section>
      <section><h5>On its screen</h5>${screen(a, lastMsg)}</section>
      <section class="insp-stats">
        <div><span>Started</span><b class="mono">${clock(a.started)}</b></div>
        <div><span>Time</span><b class="mono">${a.started ? duration((a.ended || Date.now() / 1000) - a.started) : "—"}</b></div>
        <div><span>Data pulls</span><b class="mono">${a.tools.length}</b></div>
      </section>
    </div>
  </aside>`;
}

function screen(a, lastMsg) {
  const calls = a.tools.slice(-12).reverse().map((t) => `<div class="call">
      <span class="mono muted">${clock(t.t)}</span><b class="mono">${esc(t.tool)}</b>
      <span class="mono args">${esc(Object.entries(t.args || {}).map(([k, v]) => `${k}=${v}`).join("  "))}</span>
    </div>`).join("");
  const msg = lastMsg ? `<blockquote>${esc(clip(plain(lastMsg.text), 600))}</blockquote>` : "";
  return calls || msg ? `<div class="terminal">${calls}</div>${msg}` : `<p class="muted">Blank.</p>`;
}
