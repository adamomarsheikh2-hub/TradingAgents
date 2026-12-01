// The agent drawer: what it does, what it is doing now, what it found,
// where its work goes next, and its tool calls.
import { state, focusRun, agentsOf } from "../store.js";
import { esc, clock, duration, md, plain, clip } from "../format.js";
import { status, kv } from "../ui.js";

export function render() {
  const name = state.selectedAgent;
  if (!name) return "";
  const run = state.inspectRun ? state.details[state.inspectRun] : focusRun();
  const a = agentsOf(run)[name];
  if (!a) return "";
  const now = a.status === "working" ? (plain(a.lastText) || "Working")
    : a.status === "done" ? `Finished at ${clock(a.ended)} after ${duration(a.ended - a.started)}.`
    : a.status === "error" ? `Failed: ${a.error || "the run failed while it was working."}`
    : a.status === "off" ? "Not part of this run." : "Waiting for its turn.";
  const found = Object.entries(a.outputs).filter(([, v]) => typeof v === "string" && v.trim())
    .map(([k, v]) => `**${k.replace(/_/g, " ")}**\n${v}`).join("\n\n");
  const calls = a.tools.slice(-15).reverse().map((t) => `<div><span class="muted">${clock(t.t)}</span><b>${esc(t.tool)}</b>
    <span class="args">${esc(Object.entries(t.args || {}).map(([k, v]) => `${k}=${v}`).join("  "))}</span></div>`).join("");
  const lastMsg = a.messages.length ? a.messages[a.messages.length - 1] : null;

  return `<div class="scrim" data-action="close-inspector"></div>
  <aside class="drawer" role="dialog" aria-label="${esc(a.name)}">
    <header><h2>${esc(a.name)}</h2>${status(a.status)}<button class="icon-btn" data-action="close-inspector" aria-label="Close">
      <svg viewBox="0 0 16 16"><path d="M3.7 2.6 8 6.9l4.3-4.3 1.1 1.1L9.1 8l4.3 4.3-1.1 1.1L8 9.1l-4.3 4.3-1.1-1.1L6.9 8 2.6 3.7Z"/></svg></button></header>
    <div class="body">
      <section>${kv([
        ["Started", clock(a.started)],
        ["Time", a.started ? duration((a.ended || Date.now() / 1000) - a.started) : "—"],
        ["Data pulls", String(a.tools.length)],
      ])}</section>
      <section><h5>Role</h5><p>${esc(a.role)}</p><p class="note">${esc(a.next)}</p></section>
      <section><h5>Now</h5><p>${esc(now)}</p>${lastMsg && a.status === "working" ? `<p class="note">${esc(clip(plain(lastMsg.text), 500))}</p>` : ""}</section>
      <section><h5>Findings</h5>${found ? `<div class="prose">${md(found)}</div>` : `<p class="muted">Nothing filed yet.</p>`}</section>
      <section><h5>Tool calls</h5>${calls ? `<div class="calls">${calls}</div>` : `<p class="muted">None.</p>`}</section>
    </div>
  </aside>`;
}
