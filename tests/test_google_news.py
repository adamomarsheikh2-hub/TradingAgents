"""Google News RSS: dated windows, no look-ahead, and fallback when it cannot serve."""

from __future__ import annotations

import pytest
import requests

from tradingagents.dataflows import router
from tradingagents.dataflows.config import set_config
from tradingagents.dataflows.errors import VendorUnavailableError
from tradingagents.dataflows.vendors import google_news


def _item(title, publisher, pub_date):
    date = f"<pubDate>{pub_date}</pubDate>" if pub_date else ""
    return (f"<item><title>{title} - {publisher}</title><link>https://news.google.com/x</link>"
            f"{date}<source url=\"https://example.com\">{publisher}</source></item>")


def _feed(*items):
    return f'<?xml version="1.0"?><rss version="2.0"><channel>{"".join(items)}</channel></rss>'


class _Response:
    def __init__(self, text, status=200):
        self.text, self.status_code = text, status

    def raise_for_status(self):
        if self.status_code >= 400:
            raise requests.HTTPError(f"{self.status_code}")


@pytest.fixture
def google(monkeypatch):
    """Serve a canned feed and record each request's query; no network, no identity lookup."""
    calls = []
    state = {"feed": _feed(), "status": 200}

    def fake_get(url, params=None, **kwargs):
        calls.append(params)
        if isinstance(state["feed"], Exception):
            raise state["feed"]
        return _Response(state["feed"], state["status"])

    monkeypatch.setattr(google_news.requests, "get", fake_get)
    monkeypatch.setattr(google_news, "_company_name", lambda canonical: "NVIDIA")
    state["calls"] = calls
    return state


@pytest.mark.unit
def test_articles_in_the_window_come_back_newest_first_without_the_title_suffix(google):
    google["feed"] = _feed(
        _item("Older story", "Reuters", "Mon, 12 Oct 2026 09:00:00 GMT"),
        _item("Newer story", "Bloomberg", "Thu, 15 Oct 2026 20:40:00 GMT"),
    )

    out = google_news.get_news_google("NVDA", "2026-10-08", "2026-10-15")

    assert out.index("Newer story (source: Bloomberg, 2026-10-15 20:40 UTC)") < out.index("Older story")
    assert " - Bloomberg" not in out and "news.google.com" not in out


@pytest.mark.unit
def test_nothing_published_after_the_window_reaches_the_run(google):
    google["feed"] = _feed(
        _item("Inside", "Reuters", "Thu, 15 Oct 2026 23:59:00 GMT"),
        _item("Next day", "Reuters", "Fri, 16 Oct 2026 00:00:00 GMT"),
        _item("Undated", "Reuters", None),
    )

    out = google_news.get_news_google("NVDA", "2026-10-08", "2026-10-15")

    assert "Inside" in out
    assert "Next day" not in out and "Undated" not in out


@pytest.mark.unit
def test_the_query_names_the_company_and_ends_the_day_after_the_window(google):
    google["feed"] = _feed(_item("Story", "Reuters", "Tue, 13 Oct 2026 09:00:00 GMT"))

    google_news.get_news_google("NVDA", "2026-10-08", "2026-10-15")

    assert google["calls"][0]["q"] == '("NVIDIA" OR NVDA) after:2026-10-08 before:2026-10-16'


@pytest.mark.unit
@pytest.mark.parametrize("problem", [
    "empty", "all-outside-window", "http-error", "network-error", "malformed",
])
def test_a_feed_that_cannot_serve_the_window_is_unavailable(google, problem):
    if problem == "all-outside-window":
        google["feed"] = _feed(_item("Late", "Reuters", "Sat, 17 Oct 2026 09:00:00 GMT"))
    elif problem == "http-error":
        google["status"] = 503
    elif problem == "network-error":
        google["feed"] = requests.ConnectionError("offline")
    elif problem == "malformed":
        google["feed"] = "<rss><channel><item>"

    with pytest.raises(VendorUnavailableError):
        google_news.get_news_google("NVDA", "2026-10-08", "2026-10-15")


@pytest.mark.unit
def test_the_router_falls_back_to_yahoo_when_google_cannot_serve(google, monkeypatch):
    google["feed"] = _feed()
    monkeypatch.setitem(router.VENDOR_METHODS["get_news"], "yfinance", lambda *a, **k: "yahoo news")
    set_config({"tool_vendors": {"get_news": "google_news,yfinance"}})
    try:
        assert router.route_to_vendor("get_news", "NVDA", "2026-10-08", "2026-10-15") == "yahoo news"
    finally:
        set_config({"tool_vendors": {}})


@pytest.mark.unit
@pytest.mark.parametrize(("legal", "headline"), [
    ("NVIDIA Corporation", "NVIDIA"),
    ("Apple Inc.", "Apple"),
    ("Tencent Holdings Limited", "Tencent"),
    ("Bitcoin USD", "Bitcoin"),
    ("Berkshire Hathaway Inc.", "Berkshire Hathaway"),
])
def test_legal_names_become_headline_names(legal, headline):
    assert google_news._headline_name(legal) == headline
