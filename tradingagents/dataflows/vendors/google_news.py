"""Company news from Google News RSS search (keyless).

Google News search takes a date range in the query itself (``after:`` and
``before:``), so it serves a dated window rather than only its latest items,
and it covers far more publishers than Yahoo's sampled search. Each article
is still filtered on its own publish time, so nothing published after the
analysis date can reach a run.

The feed is offered for personal, non-commercial use.
"""

import logging
import re
import xml.etree.ElementTree as ET
from datetime import UTC, datetime, timedelta
from email.utils import parsedate_to_datetime

import requests

from tradingagents.dataflows.config import get_config
from tradingagents.dataflows.date_window import in_window
from tradingagents.dataflows.errors import VendorUnavailableError
from tradingagents.dataflows.symbols import normalize_symbol

logger = logging.getLogger(__name__)

ENDPOINT = "https://news.google.com/rss/search"
TIMEOUT = 20
HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; TradingAgents news reader)"}

# Words a company's legal name carries that nobody writes in a headline.
_LEGAL_SUFFIX = re.compile(
    r"[,.]?\s+(incorporated|inc|corporation|corp|company|co|limited|ltd|plc|holdings?|"
    r"group|sa|ag|nv|se|lp|llc|usd)\.?$",
    re.IGNORECASE,
)


def _headline_name(company_name: str) -> str:
    """The name as headlines write it: 'NVIDIA Corporation' -> 'NVIDIA'."""
    name = company_name.strip()
    while (shorter := _LEGAL_SUFFIX.sub("", name).strip()) != name:
        name = shorter
    return name


def _company_name(canonical: str) -> str:
    """The instrument's name from the identity lookup the run already made, or ""."""
    try:  # imported here: the agents package imports the dataflows package
        from tradingagents.agents.context import resolve_instrument_identity
    except ImportError:
        return ""
    return _headline_name(resolve_instrument_identity(canonical).get("company_name", ""))


def _query(canonical: str, start_date: str, end_date: str) -> str:
    """Search for the symbol or the company's name, published in the window."""
    symbol = canonical.split("-")[0].split(".")[0].split("=")[0]   # BTC-USD -> BTC, 0700.HK -> 0700
    name = _company_name(canonical)
    terms = f'"{name}" OR {symbol}' if name and name.upper() != symbol.upper() else symbol
    # ``before:`` excludes its own day, so ask through the day after the window's end.
    before = (datetime.strptime(end_date, "%Y-%m-%d") + timedelta(days=1)).strftime("%Y-%m-%d")
    return f"({terms}) after:{start_date} before:{before}"


def _parse(xml_text: str) -> list[dict]:
    """The feed's items as article dicts; raises ET.ParseError on a malformed feed."""
    articles = []
    for item in ET.fromstring(xml_text).iter("item"):
        title = (item.findtext("title") or "").strip()
        if not title:
            continue
        publisher = (item.findtext("source") or "").strip()
        # Google appends " - Publisher" to every title.
        if publisher and title.endswith(f" - {publisher}"):
            title = title[: -len(publisher) - 3].strip()
        pub_date = None
        raw_date = item.findtext("pubDate")
        if raw_date:
            try:
                pub_date = parsedate_to_datetime(raw_date)
            except (TypeError, ValueError):
                pub_date = None
        articles.append({
            "title": title,
            "publisher": publisher or "Unknown",
            "link": (item.findtext("link") or "").strip(),
            "pub_date": pub_date,
        })
    return articles


def get_news_google(ticker: str, start_date: str, end_date: str) -> str:
    """News about ``ticker`` published in the window, newest first, from Google News.

    Raises VendorUnavailableError when Google does not answer or returns no dated
    article in the window, so a configured next vendor is tried.
    """
    canonical = normalize_symbol(ticker)
    resolved = "" if canonical == ticker else f" (resolved to {canonical})"
    limit = get_config()["news_article_limit"]
    params = {"q": _query(canonical, start_date, end_date), "hl": "en-US", "gl": "US", "ceid": "US:en"}
    try:
        response = requests.get(ENDPOINT, params=params, headers=HEADERS, timeout=TIMEOUT)
        response.raise_for_status()
        articles = _parse(response.text)
    except (requests.RequestException, ET.ParseError) as exc:
        raise VendorUnavailableError(f"Google News did not answer for {canonical}: {exc}") from exc

    start_dt = datetime.strptime(start_date, "%Y-%m-%d")
    end_dt = datetime.strptime(end_date, "%Y-%m-%d")
    # Undated items are dropped: only a publish time proves an item predates the run.
    in_range = [a for a in articles
                if a["pub_date"] is not None and in_window(a["pub_date"], start_dt, end_dt)]
    if not in_range:
        raise VendorUnavailableError(
            f"Google News returned no dated articles about {canonical} for {start_date}..{end_date}"
        )

    in_range.sort(key=lambda a: a["pub_date"], reverse=True)
    lines = [f"## {ticker}{resolved} News, from {start_date} to {end_date} (Google News):\n"]
    for article in in_range[:limit]:
        lines.append(f"### {article['title']} (source: {article['publisher']}, "
                     f"{article['pub_date'].astimezone(UTC):%Y-%m-%d %H:%M} UTC)")
    # Google's links are long redirect tokens: they would cost the model context
    # and tell it nothing the headline and publisher do not.
    return "\n".join(lines)
