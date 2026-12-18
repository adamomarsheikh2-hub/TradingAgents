"""Claude Code as the model, and the site password."""

import json
import subprocess

import pytest
from langchain_core.messages import HumanMessage, SystemMessage
from langchain_core.tools import tool
from pydantic import BaseModel

from tradingagents.llm_clients.claude_code_client import ChatClaudeCode, ClaudeUsageLimit, is_usage_limit


@tool
def get_price(ticker: str) -> str:
    """Latest price of a ticker."""
    return "1"


def fake_claude(monkeypatch, reply: dict):
    seen = {}

    def run(cmd, input, **kw):
        seen.update(cmd=cmd, input=input, env=kw["env"])
        return subprocess.CompletedProcess(cmd, 0, json.dumps(reply), "")

    monkeypatch.setenv("CLAUDE_CODE_OAUTH_TOKEN", "tok")
    monkeypatch.setenv("ALPACA_API_SECRET_KEY", "secret")
    monkeypatch.setattr(subprocess, "run", run)
    return seen


@pytest.mark.unit
def test_plain_tools_and_structured_calls(monkeypatch):
    seen = fake_claude(monkeypatch, {"result": "Hello", "usage": {"input_tokens": 5, "output_tokens": 2}})
    msg = ChatClaudeCode(model="opus").invoke([SystemMessage("be brief"), HumanMessage("hi")])
    assert msg.content == "Hello" and "--model" in seen["cmd"] and "opus" in seen["cmd"]
    assert seen["input"] == "hi" and "ALPACA_API_SECRET_KEY" not in seen["env"]

    fake_claude(monkeypatch, {"result": "", "structured_output": {"content": "", "tool_calls": [{"name": "get_price", "args": {"ticker": "NVDA"}}]}})
    msg = ChatClaudeCode().bind_tools([get_price]).invoke("price?")
    assert msg.tool_calls[0]["name"] == "get_price" and msg.tool_calls[0]["args"] == {"ticker": "NVDA"}

    class Rating(BaseModel):
        rating: str

    fake_claude(monkeypatch, {"result": '```json\n{"rating": "Buy"}\n```'})
    assert ChatClaudeCode().with_structured_output(Rating).invoke("rate").rating == "Buy"


@pytest.mark.unit
def test_usage_limit_is_its_own_error(monkeypatch):
    fake_claude(monkeypatch, {"is_error": True, "result": "Claude AI usage limit reached|1797600000"})
    with pytest.raises(ClaudeUsageLimit) as err:
        ChatClaudeCode().invoke("hi")
    assert is_usage_limit(f"ClaudeUsageLimit: {err.value}")


@pytest.mark.unit
def test_site_cookie_and_lockout(monkeypatch):
    pytest.importorskip("fastapi")
    from server import site_auth

    monkeypatch.setenv("SITE_PASSWORD", "pw")
    token = site_auth.make_token(now=1000)
    assert site_auth.valid(token, now=2000) and not site_auth.valid(token, now=1000 + site_auth.MAX_AGE + 1)
    assert not site_auth.valid(token[:-1] + "x", now=2000) and not site_auth.valid(None)
    monkeypatch.setenv("SITE_PASSWORD", "changed")          # a new password signs everyone out
    assert not site_auth.valid(token, now=2000)
    monkeypatch.delenv("SITE_PASSWORD")                     # no password: locked, not open
    assert not site_auth.valid(site_auth.make_token(now=1000), now=2000)
    site_auth._fails["1.2.3.4"] = [100.0] * 5
    assert site_auth._locked("1.2.3.4", 200) > 0 and site_auth._locked("1.2.3.4", 100 + site_auth.LOCK_SECONDS + 1) == 0


@pytest.mark.unit
def test_site_lock_off_opens_reads_only(monkeypatch):
    from server import site_auth
    monkeypatch.delenv("SITE_LOCK", raising=False)
    assert not site_auth.unlocked()
    monkeypatch.setenv("SITE_LOCK", "off")
    assert site_auth.unlocked()
