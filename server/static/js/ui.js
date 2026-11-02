// Small building blocks every page uses. They return HTML strings.
import { esc } from "./format.js";
import { RATING_TONE } from "./catalog.js";

export const panel = (title, body, opts = {}) => `
  <section class="panel ${opts.cls || ""}">
    ${title ? `<header class="panel-head"><h3>${esc(title)}</h3>${opts.aside || ""}</header>` : ""}
    <div class="panel-body ${opts.flush ? "flush" : ""}">${body}</div>
  </section>`;

export const kpi = (label, value, sub = "", tone = "") => `
  <div class="kpi">
    <div class="kpi-label">${esc(label)}</div>
    <div class="kpi-value ${tone}">${value}</div>
    <div class="kpi-sub">${sub}</div>
  </div>`;

export const rating = (r, size = "") => {
  if (!r) return `<span class="rating muted ${size}">—</span>`;
  const R = String(r).toUpperCase();
  return `<span class="rating ${RATING_TONE[R] || "warn"} ${size}">${esc(R)}</span>`;
};

const STATUS_LABEL = { idle: "Idle", working: "Working", done: "Done", error: "Stuck", off: "Off duty",
  running: "Running", queued: "Queued" };
export const status = (s) => `<span class="status s-${esc(s)}"><i></i>${STATUS_LABEL[s] || esc(s)}</span>`;

export const empty = (msg) => `<div class="empty">${esc(msg)}</div>`;

// A table from columns [{label, cell(row), cls}] and rows; rows link when href(row) is given.
export function table(columns, rows, opts = {}) {
  if (!rows.length) return empty(opts.empty || "Nothing yet.");
  const head = columns.map((c) => `<th class="${c.cls || ""}">${esc(c.label)}</th>`).join("");
  const body = rows.map((r) => {
    const href = opts.href ? opts.href(r) : null;
    const cells = columns.map((c) => `<td class="${c.cls || ""}">${c.cell(r)}</td>`).join("");
    return `<tr${href ? ` class="link" data-href="${esc(href)}"` : ""}>${cells}</tr>`;
  }).join("");
  return `<div class="table-wrap"><table class="grid"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

// Horizontal bars, e.g. a rating distribution: [{label, value, tone}].
export function bars(items) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return `<div class="bars">${items.map((i) => `
    <div class="bar-row">
      <span class="bar-label">${esc(i.label)}</span>
      <span class="bar-track"><span class="bar-fill ${i.tone || ""}" style="width:${(i.value / max) * 100}%"></span></span>
      <span class="bar-value">${i.value}</span>
    </div>`).join("")}</div>`;
}

// Key / value rows.
export const kv = (rows) => `<dl class="kv">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join("")}</dl>`;
