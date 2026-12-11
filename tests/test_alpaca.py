"""The Alpaca paper adapter against a fake Alpaca: order payloads, exits, stops, sync, execution."""

import json
from datetime import UTC, datetime, timedelta

import pytest

from execution import Policy, broker_for
from execution.alpaca import PAPER_URL, AlpacaBroker, AlpacaError
from execution.execute import execute_plan


class Res:
    def __init__(self, status, body):
        self.status_code, self._body = status, body
        self.content = b"" if body is None else json.dumps(body).encode()
        self.text = self.content.decode()

    def json(self):
        return self._body


class FakeAlpaca:
    """Enough of Alpaca's v2 API: account, clock, positions, orders."""

    def __init__(self):
        self.headers = {}
        self.calls = []
        self.account = {"equity": "100000", "last_equity": "100000", "cash": "100000", "buying_power": "200000",
                        "status": "ACTIVE", "trading_blocked": False, "pattern_day_trader": False, "multiplier": "2"}
        self.positions = {}
        self.orders = {}
        self.closed = []
        self.n = 0
        self.sessions = []          # trading days the calendar reports
        self.unshortable, self.hard_to_borrow = set(), set()

    def request(self, method, url, params=None, json=None, timeout=None):
        path = url.replace(PAPER_URL, "")
        self.calls.append((method, path, json))
        if path == "/v2/account":
            return Res(200, self.account)
        if path == "/v2/clock":
            return Res(200, {"is_open": True, "next_open": "2026-11-23T14:30:00Z"})
        if path == "/v2/calendar":
            return Res(200, [{"date": d} for d in self.sessions if params["start"] <= d <= params["end"]])
        if path.startswith("/v2/assets/"):
            sym = path.rsplit("/", 1)[1]
            return Res(200, {"symbol": sym, "shortable": sym not in self.unshortable, "easy_to_borrow": sym not in self.hard_to_borrow})
        if path == "/v2/positions":
            return Res(200, list(self.positions.values()))
        if path == "/v2/orders" and method == "GET":
            if params.get("status") == "closed":
                return Res(200, [o for o in self.closed if o["symbol"] == params.get("symbols")])
            sym = params.get("symbols")
            return Res(200, [o for o in self.orders.values() if not sym or o["symbol"] == sym])
        if path == "/v2/orders" and method == "POST":
            self.n += 1
            oid = f"o{self.n}"
            created = json.pop("_created", datetime.now(UTC).isoformat())
            order = {"id": oid, "created_at": created, **json}
            if json["side"] == "sell" and json.get("order_class") == "oco":
                order["type"] = "stop"   # the stop leg is what reads back as the open sell stop
                order["stop_price"] = json["stop_loss"]["stop_price"]
            if json["side"] == "sell" and json["type"] == "market":
                held = self.positions.get(json["symbol"])
                reserved = sum(int(o["qty"]) for o in self.orders.values() if o["symbol"] == json["symbol"] and o["side"] == "sell")
                if held and int(json["qty"]) > int(held["qty"]) - reserved:
                    return Res(403, {"message": "insufficient qty available (shares reserved by open orders)"})
                return Res(200, order)
            self.orders[oid] = order
            return Res(200, order)
        if path.startswith("/v2/orders/") and method == "DELETE":
            self.orders.pop(path.rsplit("/", 1)[1], None)
            return Res(204, None)
        if path.startswith("/v2/orders/") and method == "PATCH":
            o = self.orders[path.rsplit("/", 1)[1]]
            o.update(json)
            return Res(200, o)
        return Res(404, {"message": f"no route {method} {path}"})

    def hold(self, symbol, qty, avg, price):
        self.positions[symbol] = {"symbol": symbol, "qty": str(qty), "avg_entry_price": str(avg), "current_price": str(price), "side": "long"}

    def stop_order(self, symbol, qty, stop):
        self.n += 1
        self.orders[f"o{self.n}"] = {"id": f"o{self.n}", "symbol": symbol, "side": "sell", "type": "stop", "qty": str(qty),
                                     "stop_price": str(stop), "created_at": datetime.now(UTC).isoformat()}


@pytest.fixture
def alpaca(tmp_path):
    fake = FakeAlpaca()
    return fake, AlpacaBroker("key", "secret", tmp_path / "state.json", session=fake)


BRACKET = {"type": "bracket", "side": "buy", "qty": 47, "symbol": "NVDA", "entry": {"type": "limit", "price": 211.0},
           "stop_loss": 202.0, "take_profit": 227.5}


@pytest.mark.unit
def test_needs_keys_and_only_paper(tmp_path):
    with pytest.raises(AlpacaError):
        AlpacaBroker("", "", tmp_path / "s.json")
    with pytest.raises(AlpacaError):
        AlpacaBroker("k", "s", tmp_path / "s.json", base_url="https://api.alpaca.markets", session=FakeAlpaca())


@pytest.mark.unit
def test_broker_for_picks_alpaca_and_live_stays_locked(tmp_path):
    env = {"ALPACA_API_KEY_ID": "k", "ALPACA_API_SECRET_KEY": "s"}
    assert isinstance(broker_for(Policy(broker="alpaca"), tmp_path, env=env), AlpacaBroker)
    with pytest.raises(NotImplementedError):
        broker_for(Policy(broker="alpaca", mode="live"), tmp_path, env={**env, "EXEC_LIVE_CONFIRM": "yes"})


@pytest.mark.unit
def test_entry_is_a_gtc_bracket_with_stop_and_target(alpaca):
    fake, broker = alpaca
    broker.submit(dict(BRACKET))
    body = next(j for m, p, j in fake.calls if m == "POST")
    assert body["order_class"] == "bracket" and body["type"] == "limit" and body["time_in_force"] == "gtc"
    assert (body["qty"], body["limit_price"], body["stop_loss"], body["take_profit"]) == ("47", "211.00", {"stop_price": "202.00"}, {"limit_price": "227.50"})
    assert body["client_order_id"].startswith("ta-NVDA")


@pytest.mark.unit
def test_account_reads_positions_with_the_live_stop_and_initial_risk(alpaca):
    fake, broker = alpaca
    broker.submit(dict(BRACKET))
    fake.orders.clear()
    fake.hold("NVDA", 47, 211.0, 215.0)
    fake.stop_order("NVDA", 47, 205.0)
    acct = broker.account()
    p = acct.position("NVDA")
    assert (acct.equity, acct.day_start_equity, acct.buying_power) == (100000, 100000, 200000)
    assert (p.qty, p.avg_price, p.stop, p.initial_stop, p.target) == (47, 211.0, 205.0, 202.0, 227.5)


@pytest.mark.unit
def test_exit_cancels_the_protective_orders_before_selling(alpaca):
    fake, broker = alpaca
    fake.hold("NVDA", 47, 211.0, 200.0)
    fake.stop_order("NVDA", 47, 202.0)
    out = broker.submit({"type": "market", "side": "sell", "symbol": "NVDA", "qty": 47, "reason": "sell rating"})
    assert out["event"] == "sell placed" and out["left"] == 0
    methods = [(m, p.split("/")[2] if p.startswith("/v2/orders/") else p) for m, p, _ in fake.calls]
    assert methods.index(("DELETE", "orders")) < max(i for i, c in enumerate(fake.calls) if c[0] == "POST")


@pytest.mark.unit
def test_trim_at_target_leaves_the_rest_on_a_plain_stop(alpaca):
    fake, broker = alpaca
    broker.submit(dict(BRACKET))
    fake.orders.clear()
    fake.hold("NVDA", 47, 211.0, 228.0)
    fake.stop_order("NVDA", 47, 211.0)
    out = broker.submit({"type": "market", "side": "sell", "symbol": "NVDA", "qty": 23, "reason": "target"})
    assert out["left"] == 24
    reprotect = [j for m, p, j in fake.calls if m == "POST" and j["side"] == "sell" and j["type"] != "market"][-1]
    assert reprotect["type"] == "stop" and reprotect["qty"] == "24" and "order_class" not in reprotect


@pytest.mark.unit
def test_underweight_trim_keeps_stop_and_target_as_oco(alpaca):
    fake, broker = alpaca
    broker.submit(dict(BRACKET))
    fake.orders.clear()
    fake.hold("NVDA", 47, 211.0, 214.0)
    broker.submit({"type": "market", "side": "sell", "symbol": "NVDA", "qty": 23, "reason": "underweight rating"})
    oco = [j for m, p, j in fake.calls if m == "POST" and j.get("order_class") == "oco"][-1]
    assert oco["stop_loss"] == {"stop_price": "202.00"} and oco["take_profit"] == {"limit_price": "227.50"} and oco["qty"] == "24"


@pytest.mark.unit
def test_raising_the_stop_amends_the_live_stop_order(alpaca):
    fake, broker = alpaca
    fake.hold("NVDA", 47, 211.0, 222.0)
    fake.stop_order("NVDA", 47, 202.0)
    broker.submit({"type": "replace_stop", "symbol": "NVDA", "stop": 211.0})
    patch = [(p, j) for m, p, j in fake.calls if m == "PATCH"]
    assert patch and patch[0][1] == {"stop_price": "211.00"}


@pytest.mark.unit
def test_sync_records_closed_trades_in_r_and_cancels_stale_entries(alpaca):
    fake, broker = alpaca
    broker.submit(dict(BRACKET))
    fake.orders.clear()
    fake.hold("NVDA", 47, 211.0, 215.0)
    broker.sync()
    fake.positions.clear()
    fake.closed.append({"symbol": "NVDA", "side": "sell", "filled_avg_price": "202.0"})
    placed = datetime.now(UTC) - timedelta(days=6)
    fake.sessions = [(placed + timedelta(days=i)).date().isoformat() for i in range(1, 6)]   # sessions since, all closed
    fake.orders["old"] = {"id": "old", "symbol": "AMD", "side": "buy", "client_order_id": "ta-AMD-1", "created_at": placed.isoformat(), "qty": "10", "type": "limit"}
    state = broker.sync(entry_ttl_days=3)
    assert state["recent_r"] == [-1.0]
    assert "old" not in fake.orders
    assert "NVDA" not in state["positions"]


@pytest.mark.unit
def test_execute_plan_runs_in_order_skips_duplicates_and_survives_a_failure(alpaca):
    fake, broker = alpaca
    fake.hold("OLD", 10, 50.0, 40.0)
    fake.stop_order("OLD", 10, 45.0)
    fake.orders["pending"] = {"id": "pending", "symbol": "AMD", "side": "buy", "type": "limit", "qty": "5",
                              "client_order_id": "ta-AMD-1", "created_at": datetime.now(UTC).isoformat()}
    plan = {"actions": [
        {"kind": "EXIT", "ticker": "OLD", "order": {"type": "market", "side": "sell", "symbol": "OLD", "qty": 10, "reason": "stop"}},
        {"kind": "MOVE_STOP", "ticker": "GONE", "order": {"type": "replace_stop", "symbol": "GONE", "stop": 9.0}},
        {"kind": "ENTER", "ticker": "AMD", "order": {**BRACKET, "symbol": "AMD"}},
        {"kind": "ENTER", "ticker": "NVDA", "order": dict(BRACKET)},
        {"kind": "HOLD", "ticker": "X", "order": None},
    ]}
    res = {r["symbol"]: r["status"] for r in execute_plan(broker, plan)}
    assert res == {"OLD": "skipped", "GONE": "sent", "AMD": "skipped", "NVDA": "sent"}


@pytest.mark.unit
def test_status_lists_positions_and_flattened_order_legs(alpaca):
    fake, broker = alpaca
    fake.hold("NVDA", 47, 211.0, 215.0)
    fake.positions["MSFT"] = {"symbol": "MSFT", "qty": "-36", "avg_entry_price": "466", "current_price": "460",
                              "market_value": "-16560", "unrealized_pl": "216", "unrealized_plpc": "0.0129", "side": "short"}
    fake.orders["b"] = {"id": "b", "symbol": "AMD", "side": "buy", "type": "limit", "qty": "5", "limit_price": "460",
                        "client_order_id": "ta-AMD-1", "status": "new",
                        "legs": [{"symbol": "AMD", "side": "sell", "type": "stop", "qty": "5", "stop_price": "440"}]}
    s = broker.status()
    pos = {p["symbol"]: p for p in s["positions"]}
    assert pos["MSFT"]["side"] == "short" and pos["MSFT"]["qty"] == 36 and pos["MSFT"]["value"] == 16560
    assert pos["NVDA"]["side"] == "long" and pos["NVDA"]["price"] == 215
    legs = [(o["symbol"], o["type"], o["entry"], o["limit"], o["stop"]) for o in s["orders"]]
    assert ("AMD", "limit", True, 460, None) in legs and ("AMD", "stop", False, None, 440) in legs


@pytest.mark.unit
def test_cancel_entries_cancels_only_this_systems_unfilled_entries(alpaca):
    fake, broker = alpaca
    fake.hold("NVDA", 47, 211.0, 215.0)
    fake.stop_order("NVDA", 47, 205.0)                     # protects a held position: kept
    now = datetime.now(UTC).isoformat()
    fake.orders["e1"] = {"id": "e1", "symbol": "MSFT", "side": "sell", "type": "limit", "qty": "36", "client_order_id": "ta-MSFT-1", "created_at": now}
    fake.orders["e2"] = {"id": "e2", "symbol": "AMD", "side": "sell", "type": "limit", "qty": "16", "client_order_id": "ta-AMD-1", "created_at": now}
    fake.orders["m"] = {"id": "m", "symbol": "TSLA", "side": "buy", "type": "limit", "qty": "1", "client_order_id": "manual", "created_at": now}
    assert broker.cancel_entries(["msft"]) == ["MSFT"] and "e2" in fake.orders
    assert sorted(broker.cancel_entries()) == ["AMD"]
    assert "m" in fake.orders and any(o["type"] == "stop" for o in fake.orders.values())
    assert broker.journal()[-1]["event"] == "cancelled entry"


@pytest.mark.unit
def test_a_filled_brackets_held_stop_leg_is_found_and_moved_not_duplicated(alpaca):
    fake, broker = alpaca
    fake.positions["JPM"] = {"symbol": "JPM", "qty": "-1", "avg_entry_price": "317.89", "current_price": "302.2", "side": "short"}
    # Alpaca lists the filled parent with its legs only under status=all; the stop waits as "held".
    fake.orders["p"] = {"id": "p", "symbol": "JPM", "side": "sell", "type": "limit", "qty": "1", "status": "filled",
                        "client_order_id": "ta-JPM-1", "created_at": datetime.now(UTC).isoformat(),
                        "legs": [{"id": "tp", "symbol": "JPM", "side": "buy", "type": "limit", "qty": "1", "limit_price": "288.44", "status": "new"},
                                 {"id": "sl", "symbol": "JPM", "side": "buy", "type": "stop", "qty": "1", "stop_price": "332.55", "status": "held"}]}
    fake.orders["sl"] = dict(fake.orders["p"]["legs"][1])
    assert broker._live_stop("JPM", "short") == 332.55
    assert {o["status"] for o in broker.orders()} == {"new", "held"}            # the filled parent is not shown
    broker.submit({"type": "replace_stop", "symbol": "JPM", "stop": 317.89, "direction": "short"})
    assert [p for m, p, j in fake.calls if m == "PATCH"] == ["/v2/orders/sl"]
    assert not [j for m, p, j in fake.calls if m == "POST"]                     # no second stop placed


@pytest.mark.unit
def test_fills_are_read_page_by_page_and_shorts_count_as_sells(alpaca, monkeypatch):
    fake, broker = alpaca
    pages = [[{"id": f"a{i}", "symbol": "NVDA", "side": "sell_short", "qty": "1", "price": "130", "transaction_time": f"t{i}"} for i in range(100)],
             [{"id": "b", "symbol": "NVDA", "side": "buy", "qty": "100", "price": "125", "transaction_time": "t200"}]]
    seen = []

    def call(method, path, **kw):
        seen.append(kw["params"].get("page_token"))
        return pages[len(seen) - 1]
    monkeypatch.setattr(broker, "_call", call)
    got = broker.fills()
    assert len(got) == 101 and got[0]["side"] == "sell" and got[-1]["side"] == "buy" and seen == [None, "a99"]
