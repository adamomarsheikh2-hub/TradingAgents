"""Carry out a day's plan on a broker: the only place orders are sent from.

Actions run in plan order (exits and trims, stop moves, cancels, then entries).
An entry is skipped when an order for the name is already open, so running
the plan twice in a day never doubles a position, unless the plan replaces
that order, in which case the old one is cancelled first. A failed order is recorded
and the rest of the plan still runs.
"""

from .models import CANCEL, ENTER, EXIT, MOVE_STOP, TRIM

SENDS = {EXIT, TRIM, MOVE_STOP, CANCEL, ENTER}


def execute_plan(broker, plan: dict) -> list[dict]:
    results = []
    pending = set()
    if hasattr(broker, "open_orders"):
        from .alpaca import is_entry

        pending = {o["symbol"] for o in broker.open_orders() if is_entry(o)}
    for action in plan["actions"]:
        if action["kind"] not in SENDS or not action.get("order"):
            continue
        order = {**action["order"], "symbol": action["order"].get("symbol", action["ticker"])}
        if action["kind"] == CANCEL or (action["kind"] == ENTER and order.get("replace") and order["symbol"] in pending):
            try:
                gone = broker.cancel_entries([order["symbol"]], order.get("reason") or action.get("summary", ""))
                pending.discard(order["symbol"])
                if action["kind"] == CANCEL:
                    results.append({"symbol": order["symbol"], "kind": CANCEL, "status": "sent", "detail": f"cancelled {len(gone)} working entry"})
                    continue
            except Exception as exc:   # a failed cancel must not place a second entry beside the first
                results.append({"symbol": order["symbol"], "kind": action["kind"], "status": "failed", "detail": f"cancel failed: {exc}"})
                continue
        if action["kind"] == ENTER and order["symbol"] in pending:
            results.append({"symbol": order["symbol"], "kind": ENTER, "status": "skipped", "detail": "an entry order is already open"})
            continue
        if action["kind"] == ENTER and order.get("direction") == "short" and hasattr(broker, "can_short"):
            ok, why = broker.can_short(order["symbol"])
            if not ok:
                results.append({"symbol": order["symbol"], "kind": ENTER, "status": "skipped", "detail": f"short not possible: {why}"})
                continue
        if action["kind"] == EXIT and order.get("reason") == "stop" and getattr(broker, "_live_stop", None) \
                and broker._live_stop(order["symbol"], order.get("direction", "long")):
            # The broker holds a live stop order: it closes the position itself.
            results.append({"symbol": order["symbol"], "kind": EXIT, "status": "skipped", "detail": "the broker's stop order handles it"})
            continue
        try:
            done = broker.submit(order)
            results.append({"symbol": order["symbol"], "kind": action["kind"], "status": "sent", "detail": done})
            if action["kind"] == ENTER:
                pending.add(order["symbol"])
        except Exception as exc:   # one bad order must not stop the exits behind it
            results.append({"symbol": order["symbol"], "kind": action["kind"], "status": "failed", "detail": str(exc)})
    return results
