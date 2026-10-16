// Page controller: launches runs, follows them live over SSE, replays finished
// ones, and feeds every event to the bunker and the radio log.
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const ROOM_TAG = { INTEL: "INTEL", WAR: "WAR", OPS: "OPS", TAC: "TAC", HQ: "HQ" };
  const MAX_LOG = 250;

  let source = null;       // live EventSource
  let replayTimer = null;  // pending replay step
  let currentRun = null;   // run id the order card links to

  function log(room, msg, kind = "") {
    const li = document.createElement("li");
    li.className = `log-${kind || "info"} room-${String(room).toLowerCase()}`;
    const time = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    li.innerHTML = `<span class="log-time"></span><span class="log-room"></span><span class="log-msg"></span>`;
    li.children[0].textContent = time;
    li.children[1].textContent = ROOM_TAG[room] || room;
    li.children[2].textContent = msg.length > 320 ? msg.slice(0, 317) + "…" : msg;
    const list = $("log");
    list.prepend(li);
    while (list.children.length > MAX_LOG) list.lastChild.remove();
  }

  function setMode(mode, status) {
    $("mode").textContent = mode;
    $("mode").className = `chip ${mode.toLowerCase()}`;
    if (status !== undefined) $("status").textContent = status;
  }

  function showOrder({ rating, levels, text }) {
    $("order").hidden = false;
    $("order-rating").textContent = rating;
    $("order-rating").className = `order-rating r-${rating.toLowerCase()}`;
    const fmt = (v) => (v ? (String(v).includes("–") ? `$${v.replace("–", "–$")}` : `$${v}`) : "—");
    $("lv-entry").textContent = fmt(levels.entry);
    $("lv-stop").textContent = fmt(levels.stop);
    $("lv-tp").textContent = fmt(levels.tp);
    const summary = String(text || "")
      .replace(/\*\*Rating\*\*:[^\n]*/i, "")
      .replace(/\*\*Executive Summary\*\*:\s*/i, "")
      .replace(/[*#`]/g, "").trim().split(/\n\s*\n/)[0] || "";
    $("order-summary").textContent = summary.length > 600 ? summary.slice(0, 597) + "…" : summary;
  }

  function feed(e) {
    if (e.type === "run_started") {
      $("order").hidden = true;
      $("order-title").textContent = `${e.ticker} · ${e.trade_date}`;
    }
    Bunker.handle(e);
  }

  function stopAll() {
    if (source) { source.close(); source = null; }
    if (replayTimer) { clearTimeout(replayTimer); replayTimer = null; }
  }

  function finished(e, runId, replay) {
    const report = $("order-report");
    if (e.type === "run_finished" && runId) {
      report.href = `/api/runs/${runId}/report`;
      report.hidden = false;
    }
    setMode(replay ? "REPLAY" : e.type === "run_finished" ? "COMPLETE" : "ABORTED",
      e.type === "run_finished" ? `Operation complete · ${e.rating}` : `Operation aborted: ${e.error}`);
    $("go").disabled = false;
    $("replay").textContent = "▶ REPLAY LAST";
  }

  // ------------------------------------------------------------------ live
  function follow(run) {
    stopAll();
    currentRun = run.id;
    $("order-report").hidden = true;
    setMode("LIVE", `Operation ${run.ticker} · ${run.trade_date} in progress`);
    $("go").disabled = true;
    source = new EventSource(`/api/runs/${run.id}/events`);
    source.onmessage = (m) => {
      const e = JSON.parse(m.data);
      feed(e);
      if (e.type === "run_finished" || e.type === "run_failed") {
        source.close();
        source = null;
        finished(e, run.id, false);
      }
    };
    // A dropped connection (Railway ends long requests) reconnects on its own
    // with Last-Event-ID, so the scene picks up where it left off.
  }

  // ---------------------------------------------------------------- replay
  // Long waits between events shrink so a 35-minute run plays in about two.
  function replay(run, events) {
    stopAll();
    currentRun = run.id;
    $("order-report").hidden = true;
    $("replay").textContent = "■ STOP REPLAY";
    setMode("REPLAY", `Replaying ${run.ticker} · ${run.trade_date}`);
    let i = 0;
    const next = () => {
      if (i >= events.length) { replayTimer = null; $("replay").textContent = "▶ REPLAY LAST"; return; }
      const e = events[i++];
      feed(e);
      if (e.type === "run_finished" || e.type === "run_failed") finished(e, run.id, true);
      const gap = i < events.length ? events[i].t - e.t : 0;
      const delay = Math.min(3000, Math.max(160, (gap * 1000) / 22));
      replayTimer = setTimeout(next, delay);
    };
    next();
  }

  async function replayLast() {
    if (replayTimer) { stopAll(); setMode("STANDBY", "Replay stopped."); $("replay").textContent = "▶ REPLAY LAST"; return; }
    let run = null;
    try {
      const runs = await (await fetch("/api/runs")).json();
      const last = runs.find((r) => r.status === "done");
      if (last) run = await (await fetch(`/api/runs/${last.id}`)).json();
    } catch (_) { /* fall back to the bundled run */ }
    if (!run) run = await (await fetch("/static/demo-run.json")).json();
    replay(run, run.events || []);
  }

  // ---------------------------------------------------------------- launch
  $("launch").onsubmit = async (ev) => {
    ev.preventDefault();
    $("go").disabled = true;
    const res = await fetch("/api/runs", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-App-Password": $("pw").value },
      body: JSON.stringify({ ticker: $("ticker").value, trade_date: $("date").value }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMode("DENIED", body.detail || `Launch failed (${res.status})`);
      log("HQ", `Launch denied: ${body.detail || res.status}`, "err");
      $("go").disabled = false;
      return;
    }
    follow(body);
  };
  $("replay").onclick = replayLast;
  document.querySelectorAll(".cam[data-view]").forEach((b) => (b.onclick = () => {
    document.querySelectorAll(".cam[data-view]").forEach((x) => x.classList.toggle("active", x === b));
    setAuto(false);
    Bunker.view(b.dataset.view);
  }));
  function setAuto(on) {
    $("autocam").setAttribute("aria-pressed", String(on));
    $("autocam").classList.toggle("active", on);
    if (Bunker.setAutoCam) Bunker.setAutoCam(on);
  }
  $("autocam").onclick = () => setAuto($("autocam").getAttribute("aria-pressed") !== "true");

  setInterval(() => { $("clock").textContent = new Date().toUTCString().slice(17, 25) + " Z"; }, 1000);

  (async () => {
    Bunker.mount($("stage"), { log, onDecision: showOrder });
    try {
      const cfg = await (await fetch("/api/config")).json();
      $("date").value = cfg.today;
      $("date").max = cfg.today;
      $("pw-field").hidden = !cfg.password_required;
      $("models").textContent = `SUBLEVEL 3 · ${cfg.provider.toUpperCase()} · ${cfg.quick_model} / ${cfg.deep_model}`;
      const runs = await (await fetch("/api/runs")).json();
      const live = runs.find((r) => r.status === "running" || r.status === "queued");
      if (live) follow(live);
      else log("HQ", "Standing by. Launch an operation, or replay the last one.", "sys");
    } catch (err) {
      setMode("OFFLINE", "Cannot reach command server.");
    }
  })();
})();
