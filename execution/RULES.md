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
| Shorting | `EXEC_ALLOW_SHORT`: off by default. When on, Sell and Underweight calls open shorts (section 2b) |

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
| 1 | Rating is tradeable | Buy = long, full size · Overweight = long, partial size · with shorting on: Sell = short, full size · Underweight = short, partial size · Hold/Review = no trade |
| 2 | Decision is fresh | analysis no older than 3 days; older is re-analysed, not traded |
| 3 | Not already held | no pyramiding |
| 4 | Daily loss limit | no new entries once down 2% on the day |
| 5 | Drawdown limit | no new entries once 10% below the equity peak; stays halted until reset by hand |
| 6 | Open positions | at most 8 |
| 7 | Stop below entry | a usable stop exists (stated, or the ATR fallback) |
| 8 | Stop distance | between 0.5 and 4 ATR from entry: tighter is noise, wider can't be sized |
| 9 | Reward : risk | target distance ≥ 1.5 × stop distance |
| 10 | Not chasing | with no stated entry, price no more than the chase allowance past it; a stated entry always passes (the limit waits there, so it can never fill worse) |
| 11 | Stop not already hit | price is above the stop |
| 12 | Size ≥ 1 share | after every cap below |

**Levels** are read from the Portfolio Manager's decision (entry, stop, target;
ranges use their midpoint). If the decision leaves one out:
- **Entry**: the current price.
- **Stop**: 2 ATR(14) below entry.
- **Target**: 2R above entry.

**The order** is a bracket: a limit order to open, with a stop-loss and a
take-profit attached at the broker, so protection exists even when this
system is offline.

- **Where the limit sits:** an entry the decision states is a level to wait
  for, so the limit sits there. Without one, the limit sits the chase
  allowance past today's close (+1% for a long, −1% for a short; your
  `EXEC_MAX_CHASE_PCT`), so it fills at the next open unless the stock gaps
  further than the rules let it chase.
- **Size uses the worst fill:** shares are sized from the limit price, not
  the close, so the risk to the stop is never more than budgeted.
- **Timeout:** an unfilled entry is cancelled after 3 **trading sessions**
  (holidays don't use it up).

### 2b. Shorts

With `EXEC_ALLOW_SHORT=yes`, bearish calls are traded as mirror images of the
longs: the stop sits **above** the entry and the target **below** it.

- **Levels:** a bearish decision's prose often gives levels for someone who
  holds the stock (a stop below the price). Those are ignored for the short:
  only levels that read as a short (stop above the entry, target below) are
  used. Otherwise the stop is 2 ATR above the price and the target 2R below.
- **Borrow check:** a short is only sent when Alpaca reports the stock as
  shortable and easy to borrow.
- **Limits:** the same risk, position, leverage and kill-switch limits apply,
  and longs and shorts share one gross-leverage cap.

### 2b-2. What the agents are told

Before every run the server reads the broker and tells the Trader, the risk
analysts and the Portfolio Manager what the account holds (equity, buying
power, the position in this ticker, working entry orders) and exactly how each
rating will be executed for that position:

| Position | Buy | Overweight | Hold | Underweight | Sell |
|---|---|---|---|---|---|
| Flat | long, full size | long, 75% | no trade | short, 75% | short, full size |
| Long | keep | keep | keep | sell half (2nd in a row) | close |
| Short | cover all | cover half (2nd in a row) | keep | keep | keep |

So a rating is a decision for this account, not advice for every kind of
holder. (Without it the model hedged: "trim if you hold it, stay flat if not",
rated Underweight, and the rules shorted.)

### 2b-3. Working entry orders

An entry order that has not filled counts against every cap (positions,
leverage, sector, net exposure) as if it had. Each day's plan re-decides it:
kept when today's call agrees, replaced (cancel, then the new order) when the
levels or size changed, cancelled when today's call no longer enters, and left
working while today's analysis is still pending.

### 2b-4. One-way caps

- `EXEC_MAX_NET_EXPOSURE_PCT` (60): longs minus shorts, at entry prices, stays
  within this % of equity either way; an entry is sized down to fit.
- `EXEC_MAX_PER_SECTOR` (3): at most this many same-direction positions per
  sector. The eight big-tech names (NVDA AMD AVGO MSFT AAPL AMZN GOOGL META)
  count as one sector, BIG_TECH, since they move together; every other ticker's
  sector is its supply-chain benchmark ETF (XLF, XLV, XLE, XLY, XLI, XLP, XLU,
  XLB, XLRE). Entries are taken best reward : risk first.

### 2b-5. The market trend

- `EXEC_TREND_FILTER` (on): SPY's close against its `EXEC_TREND_MA_DAYS` (50)
  day average sets the trend. An entry against it (a long in a downtrend, a
  short in an uptrend) is still allowed, at `EXEC_COUNTER_TREND_SIZE` (0.5) of
  its size. With no SPY data the filter steps aside.

### 2c. The supply-chain gate

Each mapped ticker (all on the watchlist) has a supply chain: suppliers,
manufacturers, customers and peers, including foreign listings, plus its
geopolitical themes (`tradingagents/supplychain/chains.py`). These tickers are
background only and are never traded. Each run's Supply Chain Analyst reads the
day's chain scan and ends its report with a risk level, which these rules read:

| Chain risk | New long | New short | Open long |
|---|---|---|---|
| LOW, ELEVATED | normal | normal | normal |
| HIGH | trades at `EXEC_CHAIN_HIGH_SIZE` (50%) of its size | normal | stop tightens to `EXEC_CHAIN_HIGH_TRAIL_ATR` (1.5) ATR under the price |
| CRITICAL | sit out | normal | closed at market |

`EXEC_CHAIN_GATE=off` keeps the report in the agents' debate but makes these
rules ignore it. A run with no chain read passes the check.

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

Shorts follow the same rules mirrored: "up" means in the trade's favour.

1. **Stop traded** (a long's low, or a short's high, reaches the stop) → **EXIT**. The broker's stop order has already done it; the plan records it.
2. **A new call against the position:** for a long, Sell → **EXIT** and Underweight → **TRIM** half; for a short, Buy → **EXIT** (cover) and Overweight → **TRIM** half. The half-trim needs two calls against in a row (this analysis and the one before); a single one is held as noise. If the half left would be under `EXEC_MIN_TRADE_VALUE`, the whole position closes instead. Any other call keeps the position (no adding).
3. **Target reached** → **TRIM** 50%; the rest trails.
4. **Stop moves, only ever tighter** (up for a long, down for a short):
   - At +1R, the stop goes to **breakeven** (entry).
   - After breakeven or a scale-out, the stop **trails 2.5 ATR behind the best price** since entry (the high for a long, the low for a short).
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
3. **Scan the supply chains** (code only, no model): every chain member's moves against its sector,
   disruption headlines and geopolitical headlines, cached for the day. Tickers whose scan raised an
   alarm (a 3σ drop or severe headlines at several suppliers) are analysed first.
4. **Analyse** each name in turn, waiting for any run started by hand to finish first.
5. **Re-plan** with the fresh decisions and **send** every order.
6. Only then mark the analysed names as reviewed, so today's calls are acted on before they count as "seen".

Weekends and market holidays (from Alpaca's calendar) are skipped. A restart mid-cycle resumes the same evening. A failing broker is retried at most 3 times a day. The Execution page shows the autopilot's state, next run, last cycle and log.

## 7. What is not built yet

- Earnings and event blackouts (no new entries just before earnings).
- Live trading.

## Entry guard (all day, no model calls)

Every 15 minutes in market hours (`EXEC_GUARD_EVERY_MIN`), each waiting entry
order is checked and cancelled if:

- its stock has moved 2 ATR or more since the previous close, either way
  (`EXEC_GUARD_MOVE_ATR`): something happened the analysis didn't see;
- the company reports earnings within 1 trading day (`EXEC_GUARD_EARNINGS_DAYS`,
  dates from Yahoo).

The earnings check also runs right after the evening plan, so no new entry
waits into earnings. Held positions and their stops are never touched; the
next evening's analysis decides afresh. `EXEC_GUARD_ENTRIES=off` turns it off.
Limit: an order that fills in the first minutes after the open, before the
first check, is not caught.
