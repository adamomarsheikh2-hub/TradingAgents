// Small building blocks every page uses. They return HTML strings.
import { esc } from "./format.js";

export const panel = (title, body, opts = {}) => `
  <section class="panel ${opts.cls || ""}">
    ${title ? `<header class="panel-head"><h3>${esc(title)}</h3>${opts.aside ? `<div class="aside">${opts.aside}</div>` : ""}</header>` : ""}
    <div class="panel-body ${opts.flush ? "flush" : ""}">${body}</div>
  </section>`;

export const pageHead = (title, sub = "", right = "", crumbs = "") => `
  <div class="page-head">
    <div>${crumbs ? `<div class="crumbs">${crumbs}</div>` : ""}<h1>${title}</h1>${sub ? `<div class="sub">${sub}</div>` : ""}</div>
    ${right ? `<div class="right">${right}</div>` : ""}
  </div>`;

// One bordered strip of numbers: [{k, v, s, tone}].
export const stats = (items) => `<div class="stats">${items.map((i) => `
  <div class="stat"><div class="k">${esc(i.k)}</div><div class="v ${i.tone || ""}">${i.v}</div>${i.s != null ? `<div class="s">${i.s}</div>` : ""}</div>`).join("")}</div>`;

const RATING_TONE = { BUY: "pos", OVERWEIGHT: "pos", UNDERWEIGHT: "neg", SELL: "neg" };
export const ratingTone = (r) => RATING_TONE[String(r || "").toUpperCase()] || "flat";
export const rating = (r) => {
  if (!r) return `<span class="muted">—</span>`;
  const R = String(r).toUpperCase();
  return `<span class="rt ${ratingTone(R)}">${esc(R[0] + R.slice(1).toLowerCase())}</span>`;
};

const STATUS = { idle: "Waiting", working: "Working", done: "Done", error: "Failed", off: "Not in run", running: "Running", queued: "Queued" };
export const status = (s) => `<span class="status s-${esc(s)}"><i></i>${STATUS[s] || esc(s)}</span>`;

export const empty = (msg) => `<div class="empty">${esc(msg)}</div>`;

// A table from columns [{label, cell(row), cls}] and rows; rows link when href(row) is given.
export function table(columns, rows, opts = {}) {
  if (!rows.length) return empty(opts.empty || "Nothing yet.");
  const head = columns.map((c) => `<th class="${c.cls || ""}">${esc(c.label)}</th>`).join("");
  const body = rows.map((r) => {
    if (r.group) return `<tr class="group"><td colspan="${columns.length}">${esc(r.group)}</td></tr>`;
    const href = opts.href ? opts.href(r) : null;
    const attrs = opts.attrs ? opts.attrs(r) : "";
    const cells = columns.map((c) => `<td class="${c.cls || ""}">${c.cell(r)}</td>`).join("");
    return `<tr${href ? ` class="link" data-href="${esc(href)}"` : ""} ${attrs}>${cells}</tr>`;
  }).join("");
  return `<div class="table-wrap"><table class="t"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

export const kv = (rows, cls = "") => `<dl class="kv ${cls}">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join("")}</dl>`;

// A segmented control: options [[value, label]]; clicks send data-action with the value.
export const seg = (action, options, current) => `<div class="seg" role="group">${options.map(([v, l]) =>
  `<button type="button" class="${v === current ? "on" : ""}" data-action="${esc(action)}" data-value="${esc(v)}">${esc(l)}</button>`).join("")}</div>`;

// A sparkline as inline SVG, green or red by the change over the series.
export function spark(series, w = 96, h = 26) {
  const v = (series || []).map((b) => b.c).filter((x) => x != null);
  if (v.length < 2) return `<svg class="spark-svg" width="${w}" height="${h}"></svg>`;
  const lo = Math.min(...v), hi = Math.max(...v), span = hi - lo || 1;
  const pts = v.map((y, i) => `${((i / (v.length - 1)) * (w - 2) + 1).toFixed(1)},${(h - 2 - ((y - lo) / span) * (h - 4)).toFixed(1)}`).join(" ");
  const col = v[v.length - 1] >= v[0] ? "var(--pos)" : "var(--neg)";
  return `<svg class="spark-svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><polyline points="${pts}" fill="none" stroke="${col}" stroke-width="1.25" stroke-linejoin="round"/></svg>`;
}

// Share of each part in one bar: [{label, value, color}].
export function mix(parts) {
  const total = parts.reduce((n, p) => n + p.value, 0) || 1;
  return `<div class="mix">${parts.map((p) => `<span style="width:${(p.value / total) * 100}%;background:${p.color}"></span>`).join("")}</div>
    <div class="mix-legend">${parts.map((p) => `<span><i class="sw" style="background:${p.color}"></i>${esc(p.label)} <b>${p.value}</b></span>`).join("")}</div>`;
}
