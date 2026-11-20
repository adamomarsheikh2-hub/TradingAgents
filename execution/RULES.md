# Execution rulebook

The agents decide **direction**. These rules decide **whether** to trade, **how
much**, **where the stop and target sit**, and **when to get out**. They are
fixed numbers in code (`execution/`), never left to a model, and every one is
covered by a test (`tests/test_execution.py`).

All numbers below are defaults and can be changed without code: set
`EXEC_<NAME>` variables (e.g. `EXEC_RISK_PER_TRADE_PCT=0.75`) or point
`EXEC_POLICY_FILE` at a JSON file. The defaults are conservative starting
points, not recommendations. This is research software, not financial advice.

## 0. Modes and safety

| Rule | Default |
|---|---|
| Mode | `paper`: plans are dry runs and orders go to a paper journal only |
| Live trading | needs `EXEC_MODE=live` **and** `EXEC_LIVE_CONFIRM=yes`; no live broker adapter is installed yet |
| Shorting | off: a Sell on a name you don't hold is sat out |

## 1. The daily scan

Once a day, after the close, the scan builds one ordered plan:

1. **Review every open position** (section 4).
2. **Check every fresh decision** on a name not held for entry (section 2).
   Entries are taken best reward:risk first, and each one is counted against
   the caps before the next is checked, so together they can't breach a limit.
3. **Queue analyses** within a daily budget (4 runs, about 2 hours of model
   time): positions due a re-analysis first, then watchlist names
   (`EXEC_WATCHLIST`) with no fresh decision.

Plan order: exits → trims → stop moves → entries → holds → analyses → sit-outs.

## 2. Entry: execute or sit out

A trade is placed only if **every** rule passes. A plan lists all of them, passed
or failed, so a sit-out always says why.

| # | Rule | Default |
|---|---|---|
| 1 | Rating is bullish | Buy = full size, Overweight = half size; Hold/Underweight/Sell/Review = no new long |
| 2 | Decision is fresh | analysis no older than 3 days; older is re-analysed, not traded |
| 3 | Not already held | no pyramiding |
| 4 | Daily loss limit | no new entries once down 2% on the day |
| 5 | Drawdown limit | no new entries once 10% below the equity peak; stays halted until reset by hand |
| 6 | Open positions | at most 8 |
| 7 | Stop below entry | a usable stop exists (stated, or the ATR fallback) |
| 8 | Stop distance | between 0.5 and 4 ATR from entry: tighter is noise, wider can't be sized |
| 9 | Reward : risk | target distance ≥ 1.5 × stop distance |
| 10 | Not chasing | price no more than 1% above the planned entry |
| 11 | Stop not already hit | price is above the stop |
| 12 | Size ≥ 1 share | after every cap below |

**Levels** are read from the Portfolio Manager's decision (entry, stop, target;
ranges use their midpoint). If the decision leaves one out:
- **Entry**: the current price.
- **Stop**: 2 ATR(14) below entry.
- **Target**: 2R above entry.

**The order** is a bracket: a limit buy at the entry, with a stop-loss and a
take-profit attached at the broker, so protection exists even when this
system is offline. An unfilled entry is cancelled after 3 days.

## 3. Position size and leverage

Shares = the smallest of:

| Limit | Default |
|---|---|
| **Risk**: equity × risk% ÷ (entry − stop) | 0.5% of equity at risk per trade |
| **Position cap**: equity × cap ÷ entry | 10% of equity in one name |
| **Leverage cap**: (equity × cap − current exposure) ÷ entry | 1.0× gross |
| **Buying power** | whatever the broker reports |

Leverage above 1.0× needs `EXEC_ALLOW_MARGIN=yes`, and never goes above the
2.0× ceiling (US overnight margin), whatever `max_gross_leverage` says.
Intraday 4× is never used.

**Losing streak:** after 3 losing trades in a row, risk per trade is halved
until a winner.

## 4. Managing an open position (daily)

Checked in this order:

1. **Stop traded** (the day's low ≤ stop) → **EXIT**. The broker's stop order has already done it; the plan records it.
2. **New SELL call** → **EXIT** at market. **New UNDERWEIGHT call** → **TRIM** half. A new Hold, Buy or Overweight keeps the position (no adding).
3. **Target reached** → **TRIM** 50%; the rest trails.
4. **Stop moves, only ever up:**
   - At +1R, the stop goes to **breakeven** (entry).
   - After breakeven or a scale-out, the stop **trails 2.5 ATR below the highest price** since entry.
5. **Time stop:** after 20 days, if the trade is under +0.5R → **EXIT**.
6. **Re-analyse** every 5 days, or sooner if price has moved 2 ATR since the last analysis.
7. Otherwise **HOLD**.

## 5. Brokers

| `EXEC_BROKER` | What happens |
|---|---|
| `local` (default) | a simulated paper book on the volume; orders are journalled, not filled |
| `alpaca` | **Alpaca paper trading**; needs `ALPACA_API_KEY_ID` and `ALPACA_API_SECRET_KEY` (paper keys) |

How orders map to Alpaca:
- **Entry** → a GTC limit **bracket** order: the buy, plus a stop-loss and a take-profit that Alpaca holds, so protection survives this service being down. Unfilled entries are cancelled after 3 days.
- **Exit / trim** → the name's open protective orders are cancelled first (Alpaca reserves those shares), then a market sell. What's left is re-protected: stop + target as an OCO after an Underweight trim, or just the stop after taking profit at the target.
- **Raise stop** → the live stop order is amended in place.
- **Stop already traded** → nothing is sent; Alpaca's stop closed it.

Safety:
- Orders are sent only by the **autopilot** (section 6); no page or endpoint can send them.
- Running it twice in a day doesn't double a position: an entry is skipped while one is already open.
- Live trading is locked in code: only the paper endpoint is accepted.

The adapter keeps a small book (`alpaca_state.json` on the volume) for what Alpaca doesn't store: each position's initial stop (one R), open date, high since entry, the equity peak, and closed trades' R (for the losing-streak rule).

## 6. The autopilot

With `EXEC_AUTO=on`, every US trading day at `EXEC_AUTO_TIME` (New York time, default 16:30, after the close):

1. **Sync** the broker: new fills, closed trades (their R), and entries unfilled past the TTL are cancelled.
2. **Plan** the analysis queue (section 1), up to `EXEC_MAX_ANALYSES_PER_DAY`.
3. **Analyse** each name in turn, waiting for any run started by hand to finish first.
4. **Re-plan** with the fresh decisions and **send** every order.
5. Only then mark the analysed names as reviewed, so today's calls are acted on before they count as "seen".

Weekends and market holidays (from Alpaca's calendar) are skipped. A restart mid-cycle resumes the same evening. A failing broker is retried at most 3 times a day. The Execution page shows the autopilot's state, next run, last cycle and log.

## 7. What is not built yet

- Earnings and event blackouts (no new entries just before earnings).
- Short entries (Sell signals on names not held are sat out).
- Live trading.
