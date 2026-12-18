# CLAUDE.md: project handoff

Read this first. It carries everything from earlier Claude sessions (on another
Claude account) that isn't obvious from the code. Last updated 2026-12-17.

## Owner and how to talk to him

- Owner: Adam. Personal project, paper money only.
- **Keep answers short and simple.** He said: "tell me fucking simply im not
  reading all of that shit". Bullets, plain words, no walls of text.
- Ask before risky or outward actions (trades, deploys mid-cycle, deleting).

## What this is

A private copy of the open-source TradingAgents project, now fully separate
from the original (TauricResearch) repo. A team of LLM agents analyses 12
stocks every evening; fixed code rules (not the LLM) decide whether to trade,
size, stops and exits; orders go automatically to an **Alpaca paper** account.

- Repo: `adamomarsheikh2-hub/TradingAgents` (private), branch `main`.
- Live site: https://tradingagents-production-02d5.up.railway.app
- Railway: project `70afd783-37f7-4aaf-a5bc-9604af90f377`,
  service `7e0800cd-e6d0-494e-b72e-d248473b5954` (name TradingAgents),
  environment `4625d58f-1df4-4ced-89bb-55a9c1602756` (production).
  Volume mounted at `/data` (runs, trade book `alpaca_state.json`, caches).
- Build: `railway.toml` -> `Dockerfile.web` (FastAPI server). `Dockerfile` is the
  old CLI image and must NOT be used for the web service.

## DEPLOY RULES (important)

- **Never use a plain Railway "redeploy"** on this service. It once built the
  CLI image and crashed the site (~5 min outage). Deploy by pushing a commit to
  `main`, or redeploy with latestCommit: true.
- **Don't deploy 16:30-18:00 New York time** on trading days: the autopilot
  cycle is running and a restart interrupts it (it resumes, but avoid it).
- Secrets (Alpaca, OpenRouter, FRED, Alpha Vantage keys) live only in Railway
  variables. Never commit or print them.

## Code layout

| Folder | What |
|---|---|
| `tradingagents/agents/` | analysts, bull/bear researchers, managers, trader, risk debaters |
| `tradingagents/graph/` | LangGraph pipeline |
| `tradingagents/dataflows/vendors/` | Yahoo, SEC EDGAR, Google News, FRED, Alpha Vantage, StockTwits, Reddit, Polymarket |
| `tradingagents/supplychain/` | `chains.py` (supply-chain maps for every watchlist ticker), `scan.py` (daily code-only scan) |
| `tradingagents/llm_clients/` | model clients (OpenRouter via OpenAI-compatible backend) |
| `execution/` | rules engine, sizing, levels parsing, Alpaca adapter, daily scan, P&L. **`execution/RULES.md` documents every rule** |
| `server/` | FastAPI app (`app.py`), autopilot (`autopilot.py`), runs storage, `account_context.py` (tells agents the real account), static site in `server/static/` |
| `tests/` | ~97 test files; `tests/test_execution.py` covers every trading rule |
| `cli/` | original CLI, unused on Railway |

## Agent pipeline (one run = one ticker)

1. Analysts: Market, Fundamentals, News, Sentiment, Supply Chain (ends with
   chain risk LOW / ELEVATED / HIGH / CRITICAL).
2. Bull vs Bear debate -> Research Manager.
3. Trader plan (entry / stop / target).
4. Risk debate (aggressive, conservative, neutral).
5. Portfolio Manager: final rating Buy / Overweight / Hold / Underweight / Sell + levels.

Before each run the server tells Trader, risk analysts and PM the real account
(equity, buying power, this ticker's position, working orders) and exactly what
each rating will do for that position.

**Models: Claude Max via Claude Code (reset of 2026-12-17, not yet deployed).**
Provider `claude_code` (`tradingagents/llm_clients/claude_code_client.py`): each
call runs `claude -p` with no built-in tools, signed in by
`CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`), scrubbed env. All agents on
Opus (`TRADINGAGENTS_LLM_PROVIDER=claude_code`, DEEP/QUICK=`opus`). On the plan's
usage limit the autopilot stops analysing for the day; the rest wait. Claude Code
is installed in `Dockerfile.web`. No OpenRouter.

**Old models (OpenRouter, before the reset):** deep = Kimi K3.1 Pro (managers), quick = Claude Haiku
5.5 (everyone else). Set via `TRADINGAGENTS_DEEP_THINK_LLM`,
`TRADINGAGENTS_QUICK_THINK_LLM`, `TRADINGAGENTS_LLM_PROVIDER`,
`TRADINGAGENTS_LLM_BACKEND_URL`. Cost ~$0.12-0.14 per ticker, ~$30-35/month.
History: Qwen (403 on automated runs) -> DeepSeek -> Kimi + Haiku (current, 12/12 runs OK).

## Trading settings (Railway `EXEC_*` variables)

- `EXEC_BROKER=alpaca`, `EXEC_MODE=paper`, `EXEC_AUTO=on`, `EXEC_AUTO_TIME=16:30` (New York).
- Shorting on, margin on (2x gross leverage max).
- Risk per trade 2%, max position 25% of equity, **net exposure cap 80%**
  (Adam chose 80%), max 3 same-side per sector, min trade $2,000.
- Owner wants **fully automatic, no Execute button**, aggressive risk (demo).
- Rating map when flat: Buy = long full, Overweight = long 75%, Hold = nothing,
  Underweight = short 75%, Sell = short full. See RULES.md for long/short cases.
- Entries are Alpaca GTC bracket orders (stop + target held at broker);
  unfilled after 3 trading sessions -> cancelled. Breakeven at +1R, then 2.5 ATR
  trail, half off at target, 20-day time stop, losing-streak risk halving,
  re-analyse every 5 days. Entry guard: waiting entries cancelled on a 2 ATR day move or earnings within 1 trading day (RULES.md). Supply-chain gate: HIGH = half-size longs,
  CRITICAL = no longs / close longs.
- Watchlist (13, in `EXEC_WATCHLIST`; all have supply-chain maps): NVDA MSFT
  AAPL AMZN GOOGL JPM LLY XOM CAT PG NEE FCX PLD. Diversified on 2026-12-17
  (dropped AMD AVGO META TSLA as duplicates of big tech). Old names keep their
  maps so held positions are still managed.
- Big tech (NVDA AMD AVGO MSFT AAPL AMZN GOOGL META) counts as ONE sector for
  the max-3-same-side cap (`Chain.group` in `chains.py`).

## Website

Pages: Dashboard, Workflow, Trading, P&L, Decisions, Runs, Agents, System
(New Run lives on System), symbol pages with chart + levels.
Design rules from Adam: flat Webull/GitHub-like grey theme (light/dark), **no
glowy dots** (use small coloured square + text), **no agent animations or
walking figures**, keep it organised and simple, no "obvious AI" design.

Site lock (`server/site_auth.py`): every page and API needs `SITE_PASSWORD`
(30-day cookie, 5 tries then 15-min lock per IP, fails closed when unset); only
`/health` and `/login` are open. System page has Download archive
(`/api/admin/archive`) and Wipe history (`/api/admin/wipe`, needs RUN_PIN).

Older note: starting a run / cancelling orders needs a 6-digit `RUN_PIN`
(5 tries then 15-min lock; `APP_PASSWORD` still accepted as fallback).
Whether RUN_PIN is actually set in Railway was never confirmed. **The rest of
the site is public to anyone with the link.**

## State as of 2026-12-17

- Account ~$98-101k, about -2% overall. All 10 positions **short** (~83% of
  equity), almost all big tech; a December tech rally hurt. All have stops at
  Alpaca. The 10 short entry orders from 2 Dec were cancelled earlier.
- OpenRouter balance ~$15.55 -> runs out ~31 Dec. **Needs a top-up.**
- Server memory creeping up (~1.3 GB). Investigation started, not finished.
- Kimi leans bearish; stock-picking edge unproven.

## To-do (none started; ask Adam before doing)

1. ~~**Site password**~~ built 2026-12-17 (see Website). Was: `SITE_PASSWORD` var, login page,
   30-day cookie, lock every page and API except `/health`, 5 tries then
   15-min lock. Keep RUN_PIN for runs/cancels.
2. **Trading bug fixes** (2026-12-17: a, b, d, e built; c skipped by Adam "for now"):
   a. Longs blocked by misread levels (AVGO case): `complete()` keeps a parsed
      wrong-side stop; give longs the same ATR fallback as shorts and make the PM
      end with labelled Entry/Stop/Target lines.
   b. Flip-flopping ratings shrink positions: require the opposing call two days
      in a row before trimming; close remnants under $2,000.
   c. 3-day cooldown after a stop-out or target (META, JPM re-entries).
   d. ~~Big-tech cluster cap~~ done 2026-12-17 (max 3 same side).
   e. Market-trend filter: SPY vs its 50-day average (built: counter-trend entries at half size).
3. **Diversification ideas** (undecided): long/short ranking vs market with net
   ±25%, broader watchlist (energy, healthcare, staples, banks, TLT, GLD,
   EFA/EEM) with correlation caps, earnings/event calendar, volatility sizing.
4. **Claude subscription plan** (undecided): run agents on a Claude
   subscription via `claude -p` in the Railway image using
   `CLAUDE_CODE_OAUTH_TOKEN` (Adam runs `claude setup-token`). Proposed models:
   analysts Sonnet, bull/bear + Research Manager Opus (Adam asked for "high
   quality non biased" debate; Opus mapping unconfirmed), Trader Haiku, risk
   Sonnet. Open: Portfolio Manager on Opus or keep Kimi; 3-ticker pilot or all
   12. Claude process gets a scrubbed env (no Alpaca/OpenRouter keys).
5. Fix the memory creep.
6. Model upgrade menu (budget / balanced / strong / max): no choice made.

## Railway access tip

The Railway MCP connector (or CLI) needs to be connected on the new Claude
account. Use the IDs above. Check the time in New York before any deploy.
