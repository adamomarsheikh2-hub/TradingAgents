"""The daily chain scan: plain code, no model.

For one traded ticker it gathers, as of a date:

  * every chain member's price move (1, 5 and 20 days), its move against the
    sector benchmark, how unusual today's move is (in standard deviations),
    volume against normal, and distance from its 52-week range
  * recent headlines about each member, kept only when they carry a
    disruption word (export ban, outage, shortage, tariff, recall, ...)
  * recent headlines for the chain's geopolitical themes
  * a mechanical alarm (CALM / WATCH / ALERT) from the above

The result is a brief: a dict for the dashboard and a compact text for the
Supply Chain Analyst. Everything is cached per day on disk, so the tickers
that share a chain (NVDA and AMD) fetch each member once. Prices and news are
point-in-time: nothing after the as-of date is used.
"""

from __future__ import annotations

import contextvars
import hashlib
import json
import logging
import math
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import requests

from tradingagents.dataflows.config import get_config

from .chains import Chain, chain_for

logger = logging.getLogger(__name__)

NEWS_ENDPOINT = "https://news.google.com/rss/search"
HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; TradingAgents chain scan)"}
NEWS_DAYS = 4                 # headline window, ending on the as-of date
MEMBER_HEADLINES = 3          # flagged headlines kept per chain member
THEME_HEADLINES = 4           # headlines kept per geopolitical theme
WORKERS = 6

# Disruption words. Severe ones can physically break supply or block sales.
SEVERE = re.compile(
    r"\b(export (ban|control|curb|restriction)s?|sanction(s|ed)?|entity list|blacklist(ed)?|embargo|blockade|"
    r"invasion|military drills?|missiles?|earthquake|explosion|blaze|fire (at|hits|breaks out)|outage|"
    r"shut ?down|halt(s|ed)? (production|output|shipments|operations)|suspend(s|ed)? (production|output|shipments)|"
    r"bankrupt(cy)?|defaults? on|(labou?r|workers'?|union) strike|strike (at|by) workers|walkout|cyber ?attack|hack(ed)?|force majeure)\b",
    re.IGNORECASE,
)
MODERATE = re.compile(
    r"\b(recall(s|ed)?|tariffs?|shortages?|delay(s|ed)?|cuts? (guidance|forecast|outlook)|lowers? (guidance|forecast|outlook)|"
    r"warns?|downgrade(s|d)?|probe|investigation|antitrust|lawsuit|fined?|price war|layoffs?|"
    r"capex cut|slump(s|ed)?|plunge(s|d)?|tumble(s|d)?|miss(es|ed)? (estimates|expectations)|weak demand|"
    r"inventory glut|supply (crunch|constraints?|disruption))\b",
    re.IGNORECASE,
)
POSITIVE = re.compile(
    r"\b(raises? (guidance|forecast|outlook)|beats? (estimates|expectations)|record (revenue|sales|quarter)|"
    r"surge(s|d)?|upgrade(s|d)?|expands? capacity|capex (boost|increase|hike)|strong demand|order backlog)\b",
    re.IGNORECASE,
)


# ------------------------------------------------------------------ storage
def cache_dir(as_of: str) -> Path:
    path = Path(get_config()["results_dir"]) / "chain" / as_of
    path.mkdir(parents=True, exist_ok=True)
    return path


def _cached(path: Path, make):
    if path.exists():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except ValueError:
            pass
    value = make()
    try:
        path.write_text(json.dumps(value, default=str), encoding="utf-8")
    except OSError as exc:   # a read-only disk costs a refetch, not the run
        logger.warning("chain cache not written: %s", exc)
    return value


def _parallel(fn, items):
    """Map in threads, each with a copy of the caller's run config."""
    with ThreadPoolExecutor(WORKERS) as ex:
        futures = [ex.submit(contextvars.copy_context().run, fn, item) for item in items]
        return [f.result() for f in futures]


# ------------------------------------------------------------------- prices
def _closes(symbol: str, as_of: str):
    from tradingagents.dataflows.vendors.yahoo.ohlcv import load_ohlcv

    df = load_ohlcv(symbol, as_of)
    df = df[df["Close"].notna()].tail(260)
    return df


def _pct(a: float, b: float) -> float | None:
    return None if not a or a != a or b != b else (b - a) / a * 100


def price_stats(symbol: str, as_of: str) -> dict:
    """One member's moves and how unusual they are; {"error": ...} when no data."""
    try:
        df = _closes(symbol, as_of)
    except Exception as exc:   # bad symbol, vendor down: reported, not fatal
        return {"symbol": symbol, "error": f"{type(exc).__name__}: {str(exc)[:120]}"}
    if len(df) < 25:
        return {"symbol": symbol, "error": "not enough price history"}
    close = [float(c) for c in df["Close"]]
    vol = [float(v) for v in df.get("Volume", [0] * len(close)) if v == v]
    rets = [(close[i] / close[i - 1] - 1) for i in range(max(1, len(close) - 61), len(close))]
    sd = math.sqrt(sum((r - sum(rets) / len(rets)) ** 2 for r in rets) / max(1, len(rets) - 1)) if len(rets) > 2 else 0
    last_day = str(df.iloc[-1]["Date"])[:10]
    out = {
        "symbol": symbol, "date": last_day, "last": round(close[-1], 4),
        "ret1": round(_pct(close[-2], close[-1]), 2),
        "ret5": round(_pct(close[-6], close[-1]), 2),
        "ret20": round(_pct(close[-21], close[-1]), 2),
        "z1": round((close[-1] / close[-2] - 1) / sd, 2) if sd else None,
        "from_high": round(_pct(max(close), close[-1]), 2),
        "from_low": round(_pct(min(close), close[-1]), 2),
        "spark": [round(c, 4) for c in close[-30:]],
        "stale_days": (date.fromisoformat(as_of) - date.fromisoformat(last_day)).days,
    }
    if len(vol) >= 21 and sum(vol[-21:-1]) > 0:
        out["vol_ratio"] = round(vol[-1] / (sum(vol[-21:-1]) / 20), 2)
    return out


def _flags(s: dict, bench: dict | None) -> list[dict]:
    """What is unusual about a member's prices, each {level, text}."""
    if "error" in s:
        return []
    flags = []
    if s.get("z1") is not None and abs(s["z1"]) >= 2.5:
        flags.append({"level": "severe" if s["z1"] <= -3 else "moderate" if s["z1"] < 0 else "positive",
                      "text": f"unusual daily move {s['ret1']:+.1f}% ({s['z1']:+.1f}σ)"})
    if bench and "ret5" in bench:
        rel = s["ret5"] - bench["ret5"]
        s["rel5"] = round(rel, 2)
        if rel <= -6:
            flags.append({"level": "moderate", "text": f"lagging {bench['symbol']} by {abs(rel):.1f} pts over 5 days"})
        elif rel >= 6:
            flags.append({"level": "positive", "text": f"leading {bench['symbol']} by {rel:.1f} pts over 5 days"})
    if s.get("vol_ratio") and s["vol_ratio"] >= 2.5:
        flags.append({"level": "moderate", "text": f"volume {s['vol_ratio']:.1f}× normal"})
    if s.get("from_low") is not None and s["from_low"] <= 3:
        flags.append({"level": "moderate", "text": "at or near its 52-week low"})
    if s.get("from_high") is not None and s["from_high"] >= -1:
        flags.append({"level": "positive", "text": "at a 52-week high"})
    if s.get("stale_days", 0) >= 5:
        flags.append({"level": "info", "text": f"no trading for {s['stale_days']} days (holiday or halt?)"})
    return flags


# --------------------------------------------------------------------- news
def _classify(title: str) -> str | None:
    if SEVERE.search(title):
        return "severe"
    if MODERATE.search(title):
        return "moderate"
    if POSITIVE.search(title):
        return "positive"
    return None


def fetch_headlines(query: str, as_of: str, days: int = NEWS_DAYS) -> list[dict]:
    """Google News headlines for a search, published in the window ending on ``as_of``."""
    from tradingagents.dataflows.vendors.google_news import _parse

    end = datetime.strptime(as_of, "%Y-%m-%d")
    start = end - timedelta(days=days)
    q = f"{query} after:{start:%Y-%m-%d} before:{end + timedelta(days=1):%Y-%m-%d}"
    try:
        res = requests.get(NEWS_ENDPOINT, params={"q": q, "hl": "en-US", "gl": "US", "ceid": "US:en"},
                           headers=HEADERS, timeout=20)
        res.raise_for_status()
        items = _parse(res.text)
    except Exception as exc:   # no news is a gap in the brief, not a failed run
        return [{"error": f"{type(exc).__name__}: {str(exc)[:100]}"}]
    cutoff = end + timedelta(days=1)
    out = []
    for a in items:
        when = a["pub_date"]
        if when is None or when.astimezone(UTC).replace(tzinfo=None) >= cutoff:
            continue
        out.append({"title": a["title"], "source": a["publisher"], "date": when.astimezone(UTC).strftime("%Y-%m-%d"),
                    "level": _classify(a["title"])})
    out.sort(key=lambda h: h["date"], reverse=True)
    return out


def _news(query: str, as_of: str) -> list[dict]:
    key = hashlib.sha1(query.encode()).hexdigest()[:16]
    return _cached(cache_dir(as_of) / f"news_{key}.json", lambda: fetch_headlines(query, as_of))


def _prices(symbol: str, as_of: str) -> dict:
    safe = re.sub(r"[^A-Za-z0-9._=-]", "_", symbol)
    return _cached(cache_dir(as_of) / f"px_{safe}.json", lambda: price_stats(symbol, as_of))


def member_query(m) -> str:
    """A company search that stays on the business: the name next to a market word or its ticker.

    A bare name catches namesakes ("Eaton" finds a wildfire, "Arm" finds limbs).
    """
    sym = m.symbol.split(".")[0].split("=")[0].lstrip("^")
    words = ["stock", "shares", "supplier", "production", "earnings"]
    if sym.isalpha() and sym.upper() != m.name.upper():
        words.append(sym)
    return f'"{m.name}" ({" OR ".join(words)})'


# -------------------------------------------------------------------- brief
LEVEL_ORDER = {"severe": 0, "moderate": 1, "positive": 2, "info": 3}


def build_brief(ticker: str, as_of: str, fetch_news: bool = True, refresh: bool = False) -> dict | None:
    """The chain brief for ``ticker`` as of a date, or None when it has no chain."""
    chain = chain_for(ticker)
    if chain is None:
        return None
    path = cache_dir(as_of) / f"brief_{chain.ticker}.json"
    if path.exists() and not refresh:
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except ValueError:
            pass
    brief = _assemble(chain, as_of, fetch_news)
    try:
        path.write_text(json.dumps(brief, default=str), encoding="utf-8")
    except OSError as exc:
        logger.warning("chain brief not written: %s", exc)
    return brief


def _assemble(chain: Chain, as_of: str, fetch_news: bool) -> dict:
    symbols = [chain.benchmark, *dict.fromkeys(m.symbol for m in chain.members)]
    stats = dict(zip(symbols, _parallel(lambda s: _prices(s, as_of), symbols), strict=True))
    bench = stats.get(chain.benchmark)
    bench = bench if bench and "error" not in bench else None

    queries = {m.name: member_query(m) for m in chain.members if not m.name.endswith("listing")}
    member_news, theme_news = {}, {}
    if fetch_news:
        found = _parallel(lambda q: _news(q, as_of), list(queries.values()))
        member_news = dict(zip(queries, found, strict=True))
        theme_news = dict(zip(chain.themes, _parallel(lambda q: _news(q, as_of), chain.themes), strict=True))

    members = []
    for m in chain.members:
        s = dict(stats.get(m.symbol) or {"error": "no data"})
        flags = _flags(s, bench)
        heads = [h for h in member_news.get(m.name, []) if "error" not in h and h["level"]]
        heads.sort(key=lambda h: (LEVEL_ORDER[h["level"]], h["date"]), reverse=False)
        members.append({"symbol": m.symbol, "name": m.name, "tier": m.tier, "region": m.region,
                        "stats": s, "flags": flags, "headlines": heads[:MEMBER_HEADLINES]})

    themes = []
    for t in chain.themes:
        got = theme_news.get(t, [])
        err = next((h["error"] for h in got if "error" in h), None)
        themes.append({"theme": t, "error": err,
                       "headlines": [h for h in got if "error" not in h][:THEME_HEADLINES]})

    alarm, reasons = _alarm(members, themes)
    return {"ticker": chain.ticker, "as_of": as_of, "benchmark": bench or {"symbol": chain.benchmark, "error": "no data"},
            "tiers": chain.tiers, "members": members, "themes": themes, "alarm": alarm, "alarm_reasons": reasons,
            "news_checked": fetch_news, "built": datetime.now(UTC).isoformat(timespec="seconds")}


DOWNSTREAM = ("peer", "rival", "customer", "partner", "ad market")


def upstream(tier: str) -> bool:
    """Tiers the ticker depends on for supply; peers and customers are context, not chain."""
    return not any(w in tier.lower() for w in DOWNSTREAM)


def _alarm(members: list[dict], themes: list[dict]) -> tuple[str, list[str]]:
    """A mechanical read of the scan: ALERT, WATCH or CALM, and why.

    Only suppliers count (a peer's recall is not this ticker's disruption). It
    orders the analysis queue and colours the dashboard; the trading gate uses
    the Supply Chain Analyst's judgement, not this.
    """
    members = [m for m in members if upstream(m["tier"])]
    # Theme searches are about conflict by design, so they only raise a WATCH.
    severe_news = [(m["symbol"], h["title"]) for m in members for h in m["headlines"] if h["level"] == "severe"]
    severe_themes = [(t["theme"], h["title"]) for t in themes for h in t["headlines"] if h["level"] == "severe"]
    crashes = [m["symbol"] for m in members if (m["stats"].get("z1") or 0) <= -3]
    big = [m["symbol"] for m in members if (m["stats"].get("z1") or 0) <= -2.5]
    reasons = []
    if crashes:
        reasons.append(f"3σ+ drop in {', '.join(crashes)}")
    if severe_news:
        reasons.append(f"{len(severe_news)} severe company headline(s), e.g. {severe_news[0][0]}: {severe_news[0][1][:90]}")
    if severe_themes:
        reasons.append(f"{len(severe_themes)} severe geopolitical headline(s), e.g. {severe_themes[0][0]}: {severe_themes[0][1][:90]}")
    if len(big) >= 2 and not crashes:
        reasons.append(f"unusual drops in {', '.join(big)}")
    if crashes or len({sym for sym, _ in severe_news}) >= 3:
        return "ALERT", reasons
    if severe_news or len(severe_themes) >= 2 or len(big) >= 2:
        return "WATCH", reasons
    return "CALM", reasons or ["no unusual moves or disruption headlines"]


# --------------------------------------------------------------- rendering
def _fmt(v, suffix="%"):
    return "n/a" if v is None else f"{v:+.1f}{suffix}"


def render_brief(brief: dict) -> str:
    """The brief as compact text for the Supply Chain Analyst."""
    b = brief["benchmark"]
    lines = [f"# Supply-chain brief for {brief['ticker']} as of {brief['as_of']}",
             f"Benchmark {b['symbol']}: " + ("no data" if "error" in b else f"1d {_fmt(b['ret1'])}, 5d {_fmt(b['ret5'])}, 20d {_fmt(b['ret20'])}"),
             f"Mechanical scan alarm: {brief['alarm']} ({'; '.join(brief['alarm_reasons'])})", ""]
    for tier in brief["tiers"]:
        lines.append(f"## {tier}")
        for m in (x for x in brief["members"] if x["tier"] == tier):
            s = m["stats"]
            if "error" in s:
                lines.append(f"- {m['symbol']} ({m['name']}, {m['region']}): no price data")
            else:
                rel = f", vs sector {_fmt(s.get('rel5'), ' pts')}" if s.get("rel5") is not None else ""
                lines.append(f"- {m['symbol']} ({m['name']}, {m['region']}): 1d {_fmt(s['ret1'])}, 5d {_fmt(s['ret5'])}{rel}, "
                             f"20d {_fmt(s['ret20'])}, {_fmt(s['from_high'])} from 52w high")
            for f in m["flags"]:
                lines.append(f"    price flag [{f['level']}]: {f['text']}")
            for h in m["headlines"]:
                lines.append(f"    headline [{h['level']}] {h['date']} {h['source']}: {h['title']}")
        lines.append("")
    lines.append("## Geopolitics and macro themes")
    for t in brief["themes"]:
        lines.append(f"### {t['theme']}")
        if t.get("error"):
            lines.append(f"- (news unavailable: {t['error']})")
        for h in t["headlines"]:
            lines.append(f"- [{h['level'] or 'neutral'}] {h['date']} {h['source']}: {h['title']}")
        if not t["headlines"] and not t.get("error"):
            lines.append("- no headlines in the window")
    if not brief.get("news_checked"):
        lines.append("\n(Headlines were not fetched for this brief.)")
    return "\n".join(lines)


def warm(tickers, as_of: str) -> dict[str, str]:
    """Build today's briefs for the tickers that have a chain; their alarms by ticker."""
    alarms = {}
    for t in tickers:
        try:
            brief = build_brief(t, as_of)
        except Exception as exc:   # one chain failing must not stop the cycle
            logger.warning("chain scan for %s failed: %s", t, exc)
            continue
        if brief:
            alarms[brief["ticker"]] = brief["alarm"]
    return alarms
