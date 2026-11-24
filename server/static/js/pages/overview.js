// Overview: headline numbers, the latest decision, the pipeline, recent runs.
import { state, focusRun, agentsOf, decisionOf, startOf, endOf } from "../store.js";
import { TEAMS, AGENTS, RATINGS, RATING_TONE } from "../catalog.js";
import { esc, num, compact, duration, dateTime, ago, levels, money, plain, clip } from "../format.js";
import { panel, kpi, rating, status, table, bars, empty } from "../ui.js";
import { pricesFor } from "../viz/mount.js";
import { outcome } from "../viz/candles.js";

export const title = "Overview";

export function render() {
  const runs = state.runs;
  const done = runs.filter((r) => r.status === "done");
  const totals = runs.reduce((t, r) => {
    const s = r.stats || {};
    t.tools += s.tool_calls || 0; t.llm += s.llm_calls || 0; t.tokens += (s.tokens_in || 0) + (s.tokens_out || 0);
    if (r.finished && r.created) { t.time += r.finished - r.created; t.timed += 1; }
    return t;
  }, { tools: 0, llm: 0, tokens: 0, time: 0, timed: 0 });
  const last = state.decisions[0];

  const sphereStats = JSON.stringify([
    { label: "operations", value: num(runs.length) },
    { label: "decisions", value: num(state.decisions.length) },
    { label: "data pulls", value: compact(totals.tools) },
    { label: state.llm?.balance != null ? "credits left" : "llm calls", value: state.llm?.balance != null ? `$${state.llm.balance.toFixed(2)}` : compact(totals.llm) },
    { label: "tokens", value: compact(totals.tokens) },
    { label: "avg run", value: totals.timed ? duration(totals.time / totals.timed) : "—" },
  ]);

  return `<div class="hero">
      <section class="panel hero-brain">
        <header class="panel-head"><h3>brain</h3><span class="muted small mono">${last ? `last decision ${ago(last.decided)}` : "idle"}</span></header>
        <div class="viz sphere-viz" data-viz="sphere" data-key="hero" data-stats='${esc(sphereStats)}'></div>
      </section>
      ${latestDecision()}
    </div>
    <div class="cols-2-1">
      ${panel("knowledge graph", `<div class="viz graph-mini" data-viz="graph" data-key="mini"></div>`, { flush: true, aside: `<a class="link-more" href="#/graph">open graph →</a>` })}
      ${pipeline()}
    </div>
    <div class="cols-2-1">
      ${panel("recent operations", recentRuns(), { flush: true, aside: `<a class="link-more" href="#/runs">all runs →</a>` })}
      ${panel("rating mix", ratingMix())}
    </div>`;
}

function latestDecision() {
  const run = focusRun();
  const d = decisionOf(run);
  const sample = state.sample ? `<span class="tag">sample run</span>` : "";
  if (!run) return panel("Latest decision", empty("No runs yet. Launch one with New run."));
  if (!d) {
    return panel("Current operation", `
      <div class="decision-head">
        <div><div class="big-ticker">${esc(run.ticker)}</div><div class="muted">${esc(run.trade_date)} · ${status(run.status)}</div></div>
      </div>
      <p class="muted">Decision pending. Follow the agents in the <a href="#/agents">Agent room</a>.</p>`, { aside: sample });
  }
  const lv = levels(d.text);
  const summary = clip(plain(String(d.text).replace(/\*\*Rating\*\*:[^\n]*/i, "").replace(/\*\*Executive Summary\*\*:?/i, "")), 420);
  return panel("Latest decision", `
    <div class="decision-head">
      <div>
        <div class="big-ticker">${esc(run.ticker)}</div>
        <div class="muted">${esc(run.trade_date)} · decided ${dateTime(d.t)} · ${duration(endOf(run) - startOf(run))}</div>
      </div>
      ${rating(d.rating, "xl")}
    </div>
    <div class="levels">
      <div><span>Entry</span><b class="c-entry">${money(lv.entry)}</b></div>
      <div><span>Stop</span><b class="c-stop">${money(lv.stop)}</b></div>
      <div><span>Take profit</span><b class="c-tp">${money(lv.tp)}</b></div>
      <div><span>Reward : risk</span><b>${lv.rr ? lv.rr.toFixed(2) : "—"}</b></div>
    </div>
    ${chart(run, d, lv)}
    <p class="summary">${esc(summary)}</p>
    <div class="row-actions">
      <a class="btn" href="#/runs/${esc(run.id)}">Open run</a>
      ${run.sample ? "" : `<a class="btn ghost" target="_blank" rel="noopener" href="/api/runs/${esc(run.id)}/report">Full report ↗</a>`}
    </div>`, { aside: sample });
}

export function chart(run, d, lv) {
  const bars = pricesFor(run.ticker);
  const res = bars ? outcome(bars, run.trade_date, lv) : null;
  return `<div class="viz candles" data-viz="candles" data-key="${esc(run.id)}" data-ticker="${esc(run.ticker)}"
      data-date="${esc(run.trade_date)}" data-rating="${esc(String(d.rating || "").toUpperCase())}" data-levels='${esc(JSON.stringify(lv))}'></div>
    ${res ? `<div class="outcome o-${res.tone}"><span>since decision</span>${esc(res.text)}</div>` : ""}`;
}

function pipeline() {
  const run = focusRun();
  const agents = agentsOf(run);
  const rows = TEAMS.map((team) => {
    const members = AGENTS.filter((a) => a.team === team.key).map((a) => agents[a.name]).filter((a) => a.status !== "off");
    const doneN = members.filter((a) => a.status === "done").length;
    const working = members.some((a) => a.status === "working");
    const err = members.some((a) => a.status === "error");
    const st = err ? "error" : working ? "working" : doneN && doneN === members.length ? "done" : "idle";
    return `<li class="stage s-${st}">
      <span class="stage-dot"></span>
      <div class="stage-text"><b>${esc(team.name)}</b><span>${esc(team.blurb)}</span></div>
      <span class="stage-count">${doneN}/${members.length}</span>
    </li>`;
  }).join("");
  return panel("Pipeline", `<ol class="pipeline">${rows}</ol>`, { aside: run ? `<span class="muted mono">${esc(run.ticker || "")}</span>` : "" });
}

function recentRuns() {
  return table([
    { label: "Ticker", cell: (r) => `<b class="mono">${esc(r.ticker)}</b>` },
    { label: "Date", cell: (r) => `<span class="mono">${esc(r.trade_date)}</span>` },
    { label: "Status", cell: (r) => status(r.status) },
    { label: "Rating", cell: (r) => rating(r.rating) },
    { label: "Time", cls: "num", cell: (r) => (r.finished ? duration(r.finished - r.created) : "—") },
    { label: "Started", cls: "num", cell: (r) => `<span class="muted">${ago(r.created)}</span>` },
  ], state.runs.slice(0, 6), { href: (r) => `#/runs/${r.id}`, empty: "No runs yet." });
}

function ratingMix() {
  const counts = Object.fromEntries(RATINGS.map((r) => [r, 0]));
  for (const d of state.decisions) { const R = String(d.rating || "").toUpperCase(); if (R in counts) counts[R] += 1; }
  if (!state.decisions.length) return empty("Ratings appear after the first decision.");
  return bars(RATINGS.map((r) => ({ label: r, value: counts[r], tone: RATING_TONE[r] })));
}
