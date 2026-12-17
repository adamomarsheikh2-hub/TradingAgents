// New run dialog: ticker, date, which analysts, and the 6-digit run PIN.
import { state, launch } from "../store.js";
import { esc } from "../format.js";

let open = false, busy = false, error = null, preset = "";
const ANALYSTS = [["market", "Market"], ["news", "News"], ["social", "Sentiment"], ["fundamentals", "Fundamentals"], ["supply_chain", "Supply chain"]];

export const isOpen = () => open;
export function show(ticker = "") { open = true; error = null; preset = ticker; }
export function hide() { open = false; }

export function render() {
  if (!open) return "";
  const today = state.config?.today || new Date().toISOString().slice(0, 10);
  return `<div class="scrim" data-action="close-launch"></div>
  <form class="modal" data-form="launch" role="dialog" aria-label="New run">
    <header><h2>New analysis run</h2><button type="button" class="icon-btn" data-action="close-launch" aria-label="Close">
      <svg viewBox="0 0 16 16"><path d="M3.7 2.6 8 6.9l4.3-4.3 1.1 1.1L9.1 8l4.3 4.3-1.1 1.1L8 9.1l-4.3 4.3-1.1-1.1L6.9 8 2.6 3.7Z"/></svg></button></header>
    <div class="body">
      <label class="field"><span>Ticker</span><input class="input" name="ticker" value="${esc(preset)}" placeholder="NVDA, AAPL, BTC-USD" required maxlength="16" autofocus style="text-transform:uppercase"></label>
      <label class="field"><span>Trade date</span><input class="input" type="date" name="date" value="${today}" max="${today}" required></label>
      <fieldset class="field"><span>Analysts</span><div class="checkrow">
        ${ANALYSTS.map(([k, label]) => `<label><input type="checkbox" name="analysts" value="${k}" checked>${label}</label>`).join("")}
      </div></fieldset>
      <label class="field"><span>Run PIN</span><input class="input" type="password" name="password" value="${esc(state.password)}" required
        inputmode="numeric" pattern="[0-9]{6}" maxlength="6" minlength="6" autocomplete="one-time-code" placeholder="6 digits" title="The 6-digit RUN_PIN set in Railway"></label>
      ${state.config && !state.config.pin_set ? `<div class="alert">No PIN is set yet. Add RUN_PIN (6 digits) to the Railway variables, then reload.</div>` : ""}
      ${error ? `<div class="alert">${esc(error)}</div>` : ""}
      <p class="note">A full run takes 10 to 30 minutes and uses your Claude plan's usage. Crypto skips the fundamentals analyst; tickers without a mapped supply chain skip that analyst.</p>
    </div>
    <footer><button type="button" class="btn" data-action="close-launch">Cancel</button><button class="btn primary" ${busy ? "disabled" : ""}>${busy ? "Starting…" : "Start run"}</button></footer>
  </form>`;
}

export async function submit(form, rerender) {
  const analysts = [...form.querySelectorAll("input[name=analysts]:checked")].map((i) => i.value);
  if (form.password) state.password = form.password.value;
  busy = true; error = null; rerender();
  try {
    await launch({ ticker: form.ticker.value.trim().toUpperCase(), trade_date: form.date.value, analysts });
    open = false;
    location.hash = "#/workflow";
  } catch (err) {
    error = err.message;
    if (/PIN/.test(err.message)) state.password = "";   // a wrong PIN is not kept
  }
  busy = false;
  rerender();
}
