"""Model spend: run cost estimates and the OpenRouter balance, against a fake OpenRouter."""

from types import SimpleNamespace

import pytest
import requests

pytest.importorskip("fastapi")

from server import billing  # noqa: E402

CFG = {"llm_provider": "openrouter", "quick_think_llm": "deepseek/deepseek-v4.1-flash", "deep_think_llm": "deepseek/deepseek-v4-pro"}
MODELS = {"data": [
    {"id": "deepseek/deepseek-v4.1-flash", "pricing": {"prompt": "0.00000005", "completion": "0.0000002"}},
    {"id": "deepseek/deepseek-v4-pro", "pricing": {"prompt": "0.00000128", "completion": "0.00000256"}},
]}


class Res:
    def __init__(self, status, body):
        self.status_code, self._body = status, body

    def json(self):
        return self._body

    def raise_for_status(self):
        if self.status_code >= 400:
            raise requests.HTTPError(f"{self.status_code}")


@pytest.fixture
def openrouter(monkeypatch):
    billing._cache.clear()
    state = {"credits": (200, {"data": {"total_credits": 10.0, "total_usage": 1.25}}),
             "key": (200, {"data": {"label": "sk-or-...", "usage": 1.25, "usage_daily": 0.3, "usage_monthly": 1.25,
                                    "limit": None, "limit_remaining": None, "is_free_tier": False}})}

    def fake_get(url, headers=None, timeout=None):
        path = url.replace(billing.API, "")
        if path == "/models":
            return Res(200, MODELS)
        assert headers["Authorization"] == "Bearer sk-or-test"
        return Res(*state[path.strip("/")])

    monkeypatch.setattr(billing.requests, "get", fake_get)
    return state


def run(rid, tokens_in, tokens_out, status="done"):
    return SimpleNamespace(id=rid, status=status, stats={"tokens_in": tokens_in, "tokens_out": tokens_out})


@pytest.mark.unit
def test_run_cost_splits_tokens_between_the_tiers():
    prices = {"q": {"in": 0.05, "out": 0.20}, "d": {"in": 1.28, "out": 2.56}}
    cost = billing.run_cost({"tokens_in": 343_000, "tokens_out": 128_000}, prices, "q", "d")
    blend_in, blend_out = 0.85 * 0.05 + 0.15 * 1.28, 0.85 * 0.20 + 0.15 * 2.56
    assert cost == pytest.approx((343_000 * blend_in + 128_000 * blend_out) / 1e6, abs=1e-4)
    assert billing.run_cost({}, prices, "q", "d") is None


@pytest.mark.unit
def test_other_providers_are_not_tracked():
    out = billing.summary({**CFG, "llm_provider": "qwen"}, [], env={})
    assert out["tracked"] is False


@pytest.mark.unit
def test_without_a_key_prices_and_estimates_still_show(openrouter):
    out = billing.summary(CFG, [], env={})
    assert out["tracked"] and out["key_set"] is False
    assert set(out["prices"]) == {"deepseek/deepseek-v4.1-flash", "deepseek/deepseek-v4-pro"}
    assert out["est_run_cost"] > 0 and out["est_from"] == "a typical run"


@pytest.mark.unit
def test_balance_spend_and_runs_left(openrouter):
    runs = [run("a", 343_000, 128_000), run("b", 300_000, 100_000), run("c", 0, 0, status="error")]
    out = billing.summary(CFG, runs, env={"OPENROUTER_API_KEY": "sk-or-test"})
    assert out["balance"] == pytest.approx(8.75)
    assert out["key"]["usage_daily"] == 0.3
    assert out["est_from"] == "2 recent runs"
    assert out["runs_left"] == int(8.75 // out["est_run_cost"])
    assert out["run_costs"]["a"] > out["run_costs"]["b"] and out["run_costs"]["c"] is None


@pytest.mark.unit
def test_a_refused_key_is_reported_not_raised(openrouter):
    openrouter["credits"] = (401, {"error": "bad key"})
    openrouter["key"] = (401, {"error": "bad key"})
    out = billing.summary(CFG, [], env={"OPENROUTER_API_KEY": "sk-or-test"})
    assert "credits_error" in out and "key_error" in out and "runs_left" not in out


@pytest.mark.unit
def test_key_limit_is_used_when_credits_are_unavailable(openrouter):
    openrouter["credits"] = (403, {"error": "needs a management key"})
    openrouter["key"] = (200, {"data": {"usage": 2.0, "limit": 5.0, "limit_remaining": 3.0}})
    out = billing.summary(CFG, [], env={"OPENROUTER_API_KEY": "sk-or-test"})
    assert out["runs_left"] == int(3.0 // out["est_run_cost"])
