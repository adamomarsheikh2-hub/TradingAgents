// Talking to the server: REST calls and the live event stream of a run.

async function json(path, opts) {
  const res = await fetch(path, opts);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || `${res.status} ${res.statusText}`);
  return body;
}

export const api = {
  config: () => json("/api/config"),
  runs: () => json("/api/runs"),
  run: (id) => json(`/api/runs/${id}`),
  decisions: () => json("/api/decisions"),
  plan: () => json("/api/plan"),
  broker: () => json("/api/broker"),
  execute: (password) => json("/api/execute", { method: "POST", headers: { "X-App-Password": password || "" } }),
  policy: () => json("/api/policy"),
  prices: (ticker) => json(`/api/prices?ticker=${encodeURIComponent(ticker)}&days=160`),
  sample: () => json("/static/demo-run.json"),
  start: (body, password) => json("/api/runs", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-App-Password": password || "" },
    body: JSON.stringify(body),
  }),
  newsCheck: (ticker, password) => json(`/api/diag/news?ticker=${encodeURIComponent(ticker)}`, {
    headers: { "X-App-Password": password || "" },
  }),
  reportUrl: (id) => `/api/runs/${id}/report`,
};

// Follow a run's events. The browser reconnects on its own after a dropped
// connection (Railway ends long requests) and resumes from the last event id.
export function follow(id, since, onEvent) {
  const source = new EventSource(`/api/runs/${id}/events?since=${since}`);
  source.onmessage = (m) => {
    const e = JSON.parse(m.data);
    onEvent(e);
    if (e.type === "run_finished" || e.type === "run_failed") source.close();
  };
  return () => source.close();
}
