// The supply-chain panel on a symbol page: the chain by tier with each
// member's moves against the sector, disruption headlines, geopolitics, the
// scan's mechanical alarm, and the Supply Chain Analyst's risk call.
// The chain tickers are background only; nothing here is traded.
import { chain } from "../desk.js";
import { esc, pct, tone, price } from "../format.js";
import { panel, table, spark, empty } from "../ui.js";

const LEVEL = { severe: "neg", moderate: "warn", positive: "pos", info: "" };
const RISK = { LOW: "", ELEVATED: "warn", HIGH: "neg", CRITICAL: "neg" };
const SIGNAL = { SUPPORTIVE: "pos", NEUTRAL: "", ADVERSE: "neg" };
const ALARM = { CALM: "", WATCH: "warn", ALERT: "neg" };

export const riskBadge = (level) => (level ? `<span class="badge ${RISK[level] ?? ""}" title="Supply Chain Analyst's risk level">Chain ${esc(level.toLowerCase())}</span>` : "");

export function chainPanel(ticker, decision) {
  const b = chain(ticker);
  const call = decision?.chain_risk
    ? `${riskBadge(decision.chain_risk)} ${decision.chain_signal ? `<span class="badge ${SIGNAL[decision.chain_signal] ?? ""}">${esc(decision.chain_signal.toLowerCase())}</span>` : ""}`
    : "";
  if (!b || b === "loading") return panel("Supply chain", empty("Scanning the chain: prices, disruption headlines and geopolitics. The first scan of the day takes up to a minute."), { aside: call });
  if (b.error) return panel("Supply chain", `<p class="note" style="margin:0">${esc(b.error)}</p>`, { aside: call });

  const bench = b.benchmark || {};
  const head = `<div class="toolbar" style="margin-bottom:0;padding:10px 14px;border-bottom:1px solid var(--border)">
      <span>Scan ${esc(b.as_of)} <span class="badge ${ALARM[b.alarm] ?? ""}">${esc(b.alarm.toLowerCase())}</span></span>
      <span class="note">${esc((b.alarm_reasons || []).join(" · "))}</span>
      <span class="grow"></span>
      <span class="note">Sector ${esc(bench.symbol || "")}: ${bench.error ? "no data" : `5d <span class="${tone(bench.ret5)}">${pct(bench.ret5, 1)}</span> · 20d <span class="${tone(bench.ret20)}">${pct(bench.ret20, 1)}</span>`}</span>
    </div>`;

  const rows = b.tiers.flatMap((tier) => [{ group: tier }, ...b.members.filter((m) => m.tier === tier)]);
  const members = table([
    { label: "Symbol", cell: (m) => `<span class="sym">${esc(m.symbol)}</span>` },
    { label: "Company", cell: (m) => `${esc(m.name)} <span class="muted small">${esc(m.region)}</span>` },
    { label: "Last", cls: "r", cell: (m) => (m.stats.error ? "—" : price(m.stats.last)) },
    { label: "1D", cls: "r", cell: (m) => cell(m.stats.ret1) },
    { label: "5D", cls: "r", cell: (m) => cell(m.stats.ret5) },
    { label: "vs sector 5D", cls: "r", cell: (m) => (m.stats.rel5 == null ? "—" : `<span class="${tone(m.stats.rel5)}">${m.stats.rel5 > 0 ? "+" : ""}${m.stats.rel5.toFixed(1)} pts</span>`) },
    { label: "20D", cls: "r", cell: (m) => cell(m.stats.ret20) },
    { label: "30 days", cls: "spark", cell: (m) => spark((m.stats.spark || []).map((c) => ({ c })), 84, 22) },
    { label: "Flags", cls: "wrap", cell: (m) => flags(m) },
  ], rows);

  const RANK = { severe: 0, moderate: 1, positive: 2 };
  const company = b.members.flatMap((m) => m.headlines.map((h) => ({ ...h, who: m.symbol })))
    .sort((x, y) => (RANK[x.level] ?? 3) - (RANK[y.level] ?? 3) || (y.date > x.date ? 1 : y.date < x.date ? -1 : 0));
  const news = `<div class="grid cols-2" style="gap:0;border-top:1px solid var(--border)">
      <div style="border-right:1px solid var(--border)">
        <div class="panel-head"><h3>Company disruption headlines</h3><div class="aside">${company.length}</div></div>
        ${company.length ? `<ul class="feed">${company.slice(0, 15).map((h) => headline(h, h.who)).join("")}</ul>${company.length > 15 ? `<div class="note" style="padding:6px 14px">${company.length - 15} more in the agent's brief</div>` : ""}` : empty("No flagged headlines on the chain in the last few days.")}
      </div>
      <div>
        <div class="panel-head"><h3>Geopolitics and macro</h3><div class="aside">${b.themes.length} themes</div></div>
        <ul class="feed">${b.themes.map((t) => `<li><time></time><span><b>${esc(t.theme)}</b>${t.error ? ` <span class="muted">news unavailable</span>` : ""}
          ${t.headlines.length ? `<ul class="sub">${t.headlines.map((h) => `<li>${lvl(h.level)} ${esc(h.title)} <span class="muted">${esc(h.source)} · ${esc(h.date.slice(5))}</span></li>`).join("")}</ul>` : `<div class="muted">No headlines in the window.</div>`}</span></li>`).join("")}</ul>
      </div>
    </div>`;

  return panel("Supply chain", head + members + news, {
    flush: true,
    aside: `${call} <span>${b.members.length} companies · background only, never traded</span>`,
  });
}

const cell = (v) => (v == null ? "—" : `<span class="${tone(v)}">${pct(v, 1)}</span>`);
const lvl = (l) => (l ? `<span class="badge ${LEVEL[l] ?? ""}">${esc(l)}</span>` : "");

function flags(m) {
  if (m.stats.error) return `<span class="muted">no price data</span>`;
  const f = m.flags.map((x) => `<span class="badge ${LEVEL[x.level] ?? ""}">${esc(x.text)}</span>`);
  if (m.headlines.length) f.push(`<span class="badge">${m.headlines.length} headline${m.headlines.length > 1 ? "s" : ""}</span>`);
  return f.join(" ") || `<span class="muted">—</span>`;
}

const headline = (h, who) => `<li><time>${esc(h.date.slice(5))}</time><span>${lvl(h.level)} <b>${esc(who)}</b> ${esc(h.title)} <span class="muted">${esc(h.source)}</span></span></li>`;
