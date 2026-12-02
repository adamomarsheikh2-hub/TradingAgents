// Formatting and text helpers shared by every page.

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

export const num = (n) => (n == null || Number.isNaN(n) ? "—" : Number(n).toLocaleString("en-US"));
export const compact = (n) => {
  if (n == null) return "—";
  const a = Math.abs(n);
  if (a >= 1e6) return (n / 1e6).toFixed(a >= 1e7 ? 0 : 1) + "M";
  if (a >= 1e3) return (n / 1e3).toFixed(a >= 1e4 ? 0 : 1) + "k";
  return String(n);
};

export function duration(seconds) {
  if (seconds == null || seconds < 0) return "—";
  const s = Math.round(seconds);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60), r = s % 60;
  if (m < 60) return `${m}m ${String(r).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}
export const clock = (t) => (t ? new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }) : "—");
export const dateTime = (t) => (t ? new Date(t * 1000).toLocaleString([], { month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }) : "—");
export function ago(t) {
  if (!t) return "—";
  const s = Date.now() / 1000 - t;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

// Markdown-ish agent text to one readable line.
export const plain = (s) => String(s || "")
  .replace(/^#+\s*/gm, "").replace(/\*\*([^*]+)\*\*/g, "$1").replace(/[`>|]/g, "")
  .replace(/-{3,}/g, " ").replace(/\s+/g, " ").trim();
export const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

// A little markdown for reports: headings, bold, bullets, paragraphs.
export function md(text) {
  const lines = esc(text || "").split("\n");
  let html = "", list = false;
  for (const raw of lines) {
    const line = raw.trimEnd();
    const bullet = line.match(/^\s*[-*]\s+(.*)/);
    if (bullet && !list) { html += "<ul>"; list = true; }
    if (!bullet && list) { html += "</ul>"; list = false; }
    const inline = (s) => s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/`([^`]+)`/g, "<code>$1</code>");
    if (bullet) html += `<li>${inline(bullet[1])}</li>`;
    else if (/^#{1,6}\s/.test(line)) html += `<h4>${inline(line.replace(/^#+\s*/, ""))}</h4>`;
    else if (/^-{3,}$/.test(line)) html += "<hr>";
    else if (line.trim()) html += `<p>${inline(line)}</p>`;
  }
  return html + (list ? "</ul>" : "");
}

// Entry / stop / take-profit read from a decision. Labelled fields win
// ("**Entry Price**: 189.5"), then the labelled line's stated price, then prose.
export function levels(textIn) {
  const t = String(textIn || "");
  const NUM = "([\\d,]+(?:\\.\\d+)?)";
  const cl = (v) => (v ? v.replace(/,/g, "") : null);
  const first = (...res) => { for (const re of res) { const m = t.match(re); if (m) return cl(m[1]); } return null; };
  const lineOf = (label) => { const m = t.match(new RegExp(`\\*\\*${label}\\*\\*\\s*:?([^\\n]*)`, "i")); return m ? m[1] : ""; };
  const priceIn = (line, preferred) => {
    if (!line) return null;
    const pick = line.match(new RegExp(`(?:${preferred})\\s*\\$?\\s?${NUM}`, "i"));
    if (pick) return cl(pick[1]);
    const range = line.match(/\$\s?([\d.]+)\s*[–-]\s*\$?\s?([\d.]+)/);
    if (range) return `${range[1]}–${range[2]}`;
    const any = line.match(new RegExp(`\\$\\s?${NUM}`));
    return any ? cl(any[1]) : null;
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
  return { entry, stop, tp, rr: rewardRisk(entry, stop, tp) };
}

// Reward-to-risk from the levels, when all three are stated.
export function rewardRisk(entry, stop, tp) {
  const e = mid(entry), s = mid(stop), t = mid(tp);
  if (!e || !s || !t || e === s) return null;
  return Math.abs(t - e) / Math.abs(e - s);
}
export const usd = (v, d = 2) => (v == null || Number.isNaN(+v) ? "—" : `${v < 0 ? "-" : ""}$${Math.abs(+v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`);
export const price = (v) => (v == null ? "—" : (+v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
export const pct = (v, d = 2) => (v == null || !Number.isFinite(+v) ? "—" : `${v > 0 ? "+" : ""}${(+v).toFixed(d)}%`);
export const tone = (v) => (v > 0 ? "pos" : v < 0 ? "neg" : "");
// A timestamp as New York time, where the market and the autopilot keep their clock.
export const nyClock = (t) => (t ? new Date(t * 1000).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }) : "—");
export const isoTime = (iso) => String(iso || "").slice(5, 16).replace("T", " ");
export const mid = (v) => {
  if (!v) return null;
  const parts = String(v).split("–").map(Number);
  return parts.length === 2 ? (parts[0] + parts[1]) / 2 : parts[0];
};

export const money = (v) => (v ? (String(v).includes("–") ? "$" + String(v).replace("–", "–$") : `$${v}`) : "—");
