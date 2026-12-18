// Trading: the broker account, positions and open orders, today's plan from
// the rules (with every rule check), the autopilot, the journal, the policy.
import { desk, refresh } from "../desk.js";
import { esc, usd, price, num, pct, tone, isoTime } from "../format.js";
import { panel, pageHead, stats, table, kv, empty } from "../ui.js";

export const title = "Trading";

export const KIND = {
  ENTER: { label: "Enter", cls: "info" }, EXIT: { label: "Exit", cls: "neg" }, TRIM: { label: "Trim", cls: "warn" },
  MOVE_STOP: { label: "Move stop", cls: "" }, HOLD: { label: "Hold", cls: "" }, REANALYSE: { label: "Re-analyse", cls: "" },
  SIT_OUT: { label: "Sit out", cls: "" }, WORKING: { label: "Working", cls: "info" }, CANCEL: { label: "Cancel", cls: "warn" },
};
const dirWord = (a) => (a.order?.direction === "short" ? "Short" : a.order?.direction === "long" ? "Long" : "");

export function render() {
  const b = desk.broker, plan = desk.plan, auto = desk.auto;
  const right = `<button class="btn sm" data-action="replan">Refresh</button>`;
  return `${pageHead("Trading", "Paper account. The agents pick direction; fixed rules decide whether, how much, and with what protection.", right)}
    ${strip(b, plan, auto)}
    ${desk.errors.broker ? `<div class="alert">Broker: ${esc(desk.errors.broker)}</div>` : ""}
    ${panel(plan ? `Plan for ${plan.date}` : "Plan", planTable(plan), { flush: true, aside: plan ? planAside(plan) : "" })}
    <div class="grid cols-2 mt">
      ${panel("Positions", positions(b), { flush: true })}
      ${panel("Open orders", orders(b), { flush: true })}
    </div>
    <div class="grid cols-2 mt">
      ${panel("Autopilot", autopilot(auto), { aside: "Runs after the close on trading days" })}
      ${panel("Broker journal", journal(b), { flush: true })}
    </div>
    <div class="mt">${panel("Policy", plan ? policy(plan.policy) : empty("Loading…"), { aside: "Set with EXEC_* variables" })}</div>
    <p class="note mt">Research output, not financial advice. Live trading is locked; orders go to the paper account only.</p>`;
}

function strip(b, plan, auto) {
  return stats([
    { k: "Broker", v: b ? (b.broker === "local" ? "Local book" : "Alpaca paper") : "—", s: b?.account_status ? `Account ${esc(b.account_status.toLowerCase())}` : "" },
    { k: "Equity", v: usd(b?.equity, 0) },
    { k: "Buying power", v: usd(b?.buying_power, 0) },
    { k: "Market", v: b && "market_open" in b ? (b.market_open ? "Open" : "Closed") : "—", s: b && !b.market_open && b.next_open ? `Opens ${esc(isoTime(b.next_open))}` : "" },
    { k: "Leverage after plan", v: plan ? `${plan.exposure.leverage_after ?? 0}×` : "—", s: plan ? `Cap ${plan.policy.leverage_cap}×` : "" },
    { k: "Net exposure after plan", v: plan?.exposure?.net_after != null ? usd(plan.exposure.net_after, 0) : "—",
      tone: plan?.exposure?.net_after < 0 ? "neg" : "", s: plan?.policy?.max_net_exposure_pct ? `Cap ±${plan.policy.max_net_exposure_pct}% of equity` : "No cap" },
    { k: "Autopilot", v: auto ? (auto.enabled ? "On" : "Off") : "—", tone: auto?.enabled ? "pos" : "", s: auto?.enabled ? `Next ${esc(isoTime(auto.next_run))}` : "Set EXEC_AUTO=on" },
  ]);
}

function positions(b) {
  if (!b) return empty("Loading…");
  return table([
    { label: "Symbol", cell: (p) => `<span class="sym">${esc(p.symbol)}</span>` },
    { label: "Side", cell: (p) => (p.side === "short" ? "Short" : "Long") },
    { label: "Qty", cls: "r", cell: (p) => num(p.qty) },
    { label: "Avg", cls: "r", cell: (p) => price(p.avg) },
    { label: "Last", cls: "r", cell: (p) => price(p.price) },
    { label: "Value", cls: "r", cell: (p) => usd(p.value, 0) },
    { label: "P&L", cls: "r", cell: (p) => `<span class="${tone(p.pl)}">${usd(p.pl, 0)}</span>` },
    { label: "P&L %", cls: "r", cell: (p) => `<span class="${tone(p.pl_pct)}">${pct(p.pl_pct)}</span>` },
  ], b.positions || [], { href: (p) => `#/t/${p.symbol}`, empty: "No open positions." });
}

function orders(b) {
  if (!b) return empty("Loading…");
  return table([
    { label: "Symbol", cell: (o) => `<span class="sym">${esc(o.symbol)}</span>` },
    { label: "Role", cell: (o) => (o.entry ? "Entry" : o.type === "stop" ? "Stop" : o.type === "limit" ? "Target" : esc(o.type)) },
    { label: "Side", cell: (o) => esc(o.side) },
    { label: "Qty", cls: "r", cell: (o) => num(o.qty) },
    { label: "Price", cls: "r", cell: (o) => price(o.limit ?? o.stop) },
    { label: "Placed", cls: "r", cell: (o) => `<span class="muted">${esc(isoTime(o.created))}</span>` },
  ], b.orders || [], { href: (o) => `#/t/${o.symbol}`, empty: "No open orders." });
}

function planAside(plan) {
  const n = (k) => plan.actions.filter((a) => a.kind === k).length;
  return `${n("ENTER")} entries · ${n("WORKING")} working · ${n("CANCEL")} cancels · ${n("EXIT") + n("TRIM")} exits · ${n("SIT_OUT")} sit-outs`;
}

function planTable(plan) {
  if (desk.errors.plan) return `<div class="alert" style="margin:12px">${esc(desk.errors.plan)}</div>`;
  if (!plan) return empty("Running today's rules…");
  const rows = plan.actions;
  const t = table([
    { label: "Action", cell: (a) => { const k = KIND[a.kind] || { label: a.kind, cls: "" };
      const text = a.kind === "ENTER" ? (a.order?.replace ? `Replace · ${dirWord(a)}` : dirWord(a) || k.label) : a.kind === "WORKING" ? `Working · ${dirWord(a)}` : k.label;
      return `<span class="badge ${k.cls}">${esc(text)}</span>`; } },
    { label: "Symbol", cell: (a) => `<a class="sym" href="#/t/${esc(a.ticker)}">${esc(a.ticker)}</a>` },
    { label: "Qty", cls: "r", cell: (a) => (a.order?.qty != null ? num(a.order.qty) : "—") },
    { label: "Entry", cls: "r", cell: (a) => (a.order?.entry ? price(a.order.entry.price) : a.order?.limit ? price(a.order.limit) : "—") },
    { label: "Stop", cls: "r", cell: (a) => (a.order?.stop_loss ? price(a.order.stop_loss) : a.order?.stop ? price(a.order.stop) : "—") },
    { label: "Target", cls: "r", cell: (a) => (a.order?.take_profit ? price(a.order.take_profit) : a.order?.target ? price(a.order.target) : "—") },
    { label: "Risk", cls: "r", cell: (a) => (a.order?.risk ? usd(a.order.risk, 0) : "—") },
    { label: "Value", cls: "r", cell: (a) => (a.order?.value ? usd(a.order.value, 0) : "—") },
    { label: "Why", cls: "wrap", cell: (a) => checks(a) },
  ], rows, { empty: "No decisions or positions to act on." });
  const missing = plan.missing_prices?.length ? `<div class="note" style="padding:8px 14px">No prices for ${esc(plan.missing_prices.join(", "))}; skipped.</div>` : "";
  const queue = plan.analyse.length || plan.analyse_later.length
    ? `<div class="note" style="padding:8px 14px;border-top:1px solid var(--border)">To analyse next cycle: ${esc(plan.analyse.join(", ") || "none")}${plan.analyse_later.length ? ` · later: ${esc(plan.analyse_later.join(", "))}` : ""}</div>` : "";
  return t + missing + queue;
}

export function checks(a, open = false) {
  if (!a.checks?.length) return `<span class="muted">${esc(a.summary)}</span>`;
  if (a.checks.length === 1) return `<span class="muted">${esc(a.checks[0].detail)}</span>`;
  const passed = a.checks.filter((c) => c.ok).length;
  const failed = a.checks.filter((c) => !c.ok).map((c) => c.rule);
  return `<details class="inline" ${open ? "open" : ""}><summary>${passed}/${a.checks.length} rules passed${failed.length ? ` · <span class="neg">${esc(failed.join(", "))}</span>` : ""}</summary>
    <ul class="checks">${a.checks.map((c) => `<li><span class="${c.ok ? "ok" : "no"}">${c.ok ? "✓" : "✗"}</span><span>${esc(c.rule)}</span><em>${esc(c.detail)}</em></li>`).join("")}</ul></details>`;
}

function autopilot(a) {
  if (!a) return empty("Loading…");
  const last = a.last_summary;
  const rows = [
    ["State", a.enabled ? `On · ${esc(a.phase)}` : "Off"],
    ["Runs at", esc(a.run_at)],
    ["Next run", esc(isoTime(a.next_run))],
    ["Last cycle", esc(a.last_done || "never")],
  ];
  if (last && !last.skipped) {
    rows.push(["Analysed", (last.analysed || []).map((x) => `${esc(x.ticker)} ${esc(x.rating || "—")}`).join(", ") || "none"]);
    rows.push(["Orders", (last.orders || []).map((o) => `${esc(o.symbol)} ${esc(o.kind)} ${esc(o.status)}`).join(", ") || "none"]);
  } else if (last?.skipped) rows.push(["Last", esc(last.skipped)]);
  const log = (a.log || []).slice(-8).reverse();
  return kv(rows) + (log.length ? `<ul class="feed" style="margin:12px -14px -12px;border-top:1px solid var(--border)">${log.map((l) => `<li><time>${esc(isoTime(l.at))}</time><span>${esc(l.msg)}</span></li>`).join("")}</ul>` : "");
}

function journal(b) {
  const j = (b?.journal || []).slice(-14).reverse();
  if (!j.length) return empty(b ? "No orders yet." : "Loading…");
  return table([
    { label: "Time", cell: (e) => `<span class="muted">${esc(isoTime(e.at || e.date))}</span>` },
    { label: "Event", cell: (e) => esc(e.event || e.status || e.type) },
    { label: "Symbol", cell: (e) => `<span class="sym">${esc(e.symbol || "")}</span>` },
    { label: "Detail", cls: "wrap", cell: (e) => `<span class="muted">${esc([e.qty && `qty ${e.qty}`, e.limit && `limit ${e.limit}`, e.stop && `stop ${e.stop}`, e.target && `target ${e.target}`, e.r != null && `${e.r}R`, e.reason].filter(Boolean).join(" · "))}</span>` },
  ], j);
}

function policy(p) {
  const groups = [
    ["Sizing", [
      ["Risk per trade", `${p.risk_per_trade_pct}% of equity`],
      ["Overweight / underweight", `${p.overweight_size * 100}% of full size`],
      ["Max position", `${p.max_position_pct}% of equity`],
      ["Losing streak", `${p.losing_streak} losses, then risk × ${p.streak_risk_factor}`],
      ["Supply chain HIGH", p.chain_gate ? `longs at ${p.chain_high_size * 100}% size` : "Off"],
    ]],
    ["Entries", [
      ["Min reward : risk", `${p.min_reward_risk}`],
      ["Stop range", `${p.min_stop_atr}–${p.max_stop_atr} ATR (default ${p.fallback_stop_atr})`],
      ["Max chase", `${p.max_chase_pct}%`],
      ["Entry expires", `${p.entry_ttl_days} trading days`],
      ["Decision max age", `${p.max_decision_age_days} days`],
      ["Supply chain CRITICAL", p.chain_gate ? "no new longs, longs closed" : "Off"],
    ]],
    ["Limits", [
      ["Max positions", `${p.max_open_positions}`],
      ["Net exposure", p.max_net_exposure_pct ? `±${p.max_net_exposure_pct}% of equity` : "Off"],
      ["Sector cap", p.max_per_sector ? `${p.max_per_sector} same side` : "Off"],
      ["Leverage", `${p.leverage_cap}× ${p.allow_margin ? "(margin)" : "(cash)"}`],
      ["Shorting", p.allow_short ? "Allowed" : "Off"],
      ["Daily loss stop", `${p.max_daily_loss_pct}%`],
      ["Drawdown halt", `${p.max_drawdown_pct}% from peak`],
    ]],
    ["Exits", [
      ["Breakeven stop", `at +${p.breakeven_at_r}R`],
      ["Trailing stop", `${p.trail_atr} ATR`],
      ["Scale out", `${p.scale_out_pct}% at target`],
      ["Time stop", `${p.max_holding_days} days under ${p.time_stop_min_r}R`],
      ["Re-analyse", `every ${p.reanalyse_every_days} days or ${p.reanalyse_move_atr} ATR move`],
      ["Analyses per day", `${p.max_analyses_per_day}`],
    ]],
  ];
  return `<div class="policy">${groups.map(([h, rows]) =>
    `<section><h4>${esc(h)}</h4>${kv(rows.map(([k, v]) => [k, esc(v)]))}</section>`).join("")}</div>`;
}

export function onAction(name) {
  if (name === "replan") { desk.plan = null; refresh(); }
}
