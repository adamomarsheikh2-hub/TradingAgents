// New run dialog: ticker, date, which analysts, and the password if one is set.
import { state, launch } from "../store.js";
import { esc } from "../format.js";

let open = false, busy = false, error = null;
const ANALYSTS = [["market", "Market"], ["news", "News"], ["social", "Sentiment"], ["fundamentals", "Fundamentals"]];

export const isOpen = () => open;
export function show() { open = true; error = null; }
export function hide() { open = false; }

export function render() {
  if (!open) return "";
  const today = state.config?.today || new Date().toISOString().slice(0, 10);
  return `<div class="modal-back" data-action="close-launch"></div>
  <form class="modal" data-form="launch" role="dialog" aria-label="New run">
    <header><h2>New operation</h2><button type="button" class="icon-btn" data-action="close-launch" aria-label="Close">✕</button></header>
    <label class="field"><span>Ticker</span><input class="input mono" name="ticker" placeholder="NVDA, AAPL, BTC-USD" required maxlength="16" autofocus></label>
    <label class="field"><span>Trade date</span><input class="input mono" type="date" name="date" value="${today}" max="${today}" required></label>
    <fieldset class="field"><span>Analysts</span><div class="checks">
      ${ANALYSTS.map(([k, label]) => `<label class="check"><input type="checkbox" name="analysts" value="${k}" checked>${label}</label>`).join("")}
    </div></fieldset>
    ${state.config?.password_required ? `<label class="field"><span>Password</span><input class="input" type="password" name="password" value="${esc(state.password)}" required></label>` : ""}
    ${error ? `<div class="alert">${esc(error)}</div>` : ""}
    <p class="muted small">A full run takes about 20 to 35 minutes and uses your model credits. Crypto skips the fundamentals analyst.</p>
    <footer><button type="button" class="btn ghost" data-action="close-launch">Cancel</button><button class="btn primary" ${busy ? "disabled" : ""}>${busy ? "Launching…" : "Launch"}</button></footer>
  </form>`;
}

export async function submit(form, rerender) {
  const analysts = [...form.querySelectorAll("input[name=analysts]:checked")].map((i) => i.value);
  if (form.password) state.password = form.password.value;
  busy = true; error = null; rerender();
  try {
    await launch({ ticker: form.ticker.value.trim(), trade_date: form.date.value, analysts });
    open = false;
    location.hash = "#/agents";
  } catch (err) {
    error = err.message;
  }
  busy = false;
  rerender();
}
