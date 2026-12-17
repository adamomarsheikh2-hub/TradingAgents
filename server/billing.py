"""What the models cost: the OpenRouter balance, usage, and an estimate per run.

OpenRouter reports the account's credits and the key's spend; model prices
come from its public model list. A run's cost is estimated from the tokens
it used and those prices: the quick model handles most of a run, the deep
model the two manager calls (QUICK_SHARE of tokens to the quick tier).
"""

import os
import time

import requests

API = "https://openrouter.ai/api/v1"
QUICK_SHARE = 0.85
TYPICAL_RUN = {"tokens_in": 343_000, "tokens_out": 128_000}   # one measured full analysis
_cache: dict[str, tuple[float, object]] = {}


def _cached(key: str, ttl: float, fetch):
    hit = _cache.get(key)
    if hit and time.time() - hit[0] < ttl:
        return hit[1]
    value = fetch()
    _cache[key] = (time.time(), value)
    return value


def _get(path: str, api_key: str | None = None) -> dict:
    headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
    res = requests.get(API + path, headers=headers, timeout=15)
    res.raise_for_status()
    return res.json()


def model_prices(models: list[str]) -> dict[str, dict]:
    """USD per million tokens, in and out, for each model OpenRouter lists."""
    data = _cached("models", 3600, lambda: _get("/models")["data"])
    out = {}
    for m in data:
        if m["id"] in models:
            p = m.get("pricing", {})
            out[m["id"]] = {"in": float(p.get("prompt", 0)) * 1e6, "out": float(p.get("completion", 0)) * 1e6}
    return out


def run_cost(stats: dict | None, prices: dict, quick: str, deep: str) -> float | None:
    """Estimated USD for a run's tokens, split between the two tiers."""
    if not stats or not (stats.get("tokens_in") or stats.get("tokens_out")):
        return None
    q, d = prices.get(quick), prices.get(deep)
    if not q or not d:
        return None
    blend_in = QUICK_SHARE * q["in"] + (1 - QUICK_SHARE) * d["in"]
    blend_out = QUICK_SHARE * q["out"] + (1 - QUICK_SHARE) * d["out"]
    return round((stats.get("tokens_in", 0) * blend_in + stats.get("tokens_out", 0) * blend_out) / 1e6, 4)


def balance(api_key: str) -> dict:
    """Account credits and this key's spend; either half may be missing if OpenRouter refuses it."""
    def fetch():
        out: dict = {}
        try:
            c = _get("/credits", api_key)["data"]
            out.update(total_credits=float(c.get("total_credits") or 0), total_usage=float(c.get("total_usage") or 0))
            out["balance"] = round(out["total_credits"] - out["total_usage"], 4)
        except requests.RequestException as exc:
            out["credits_error"] = str(exc)
        try:
            k = _get("/key", api_key)["data"]
            out["key"] = {name: k.get(name) for name in ("label", "usage", "usage_daily", "usage_weekly", "usage_monthly",
                                                         "limit", "limit_remaining", "is_free_tier")}
        except requests.RequestException as exc:
            out["key_error"] = str(exc)
        return out
    return _cached(f"balance:{api_key[-6:]}", 60, fetch)


def summary(config: dict, runs: list, env=None) -> dict:
    """Everything the site shows about model spend."""
    env = os.environ if env is None else env
    provider = config.get("llm_provider")
    quick, deep = config.get("quick_think_llm"), config.get("deep_think_llm")
    out = {"provider": provider, "quick_model": quick, "deep_model": deep}
    if provider == "claude_code":
        return {**out, "tracked": False, "detail": "Claude Max plan through Claude Code: no per-run cost; runs pause if the plan's usage limit is hit."}
    if provider != "openrouter":
        return {**out, "tracked": False, "detail": "Balance tracking covers OpenRouter."}
    key = env.get("OPENROUTER_API_KEY", "")
    try:
        prices = model_prices([quick, deep])
    except requests.RequestException as exc:
        prices, out["prices_error"] = {}, str(exc)
    costs = [c for c in (run_cost(r.stats, prices, quick, deep) for r in runs if r.status == "done") if c]
    typical = run_cost(TYPICAL_RUN, prices, quick, deep)
    per_run = round(sum(costs[-10:]) / len(costs[-10:]), 4) if costs else typical
    out.update(tracked=True, prices=prices, est_run_cost=per_run, est_from=(f"{len(costs[-10:])} recent run" + ("s" if len(costs[-10:]) != 1 else "")) if costs else "a typical run",
               run_costs={r.id: run_cost(r.stats, prices, quick, deep) for r in runs})
    if not key:
        return {**out, "key_set": False, "detail": "Add OPENROUTER_API_KEY in Railway to see the balance."}
    out["key_set"] = True
    out.update(balance(key))
    left = out.get("balance")
    if left is None and out.get("key", {}).get("limit_remaining") is not None:
        left = out["key"]["limit_remaining"]
    if left is not None and per_run:
        out["runs_left"] = int(left // per_run)
    return out
