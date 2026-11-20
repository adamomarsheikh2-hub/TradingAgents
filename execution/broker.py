"""The broker boundary. The rules never talk to a broker; this layer does.

PaperBroker keeps a simulated account in a JSON file. A live adapter
(Alpaca, IBKR) implements the same three methods and is used only when the
policy's mode is "live" AND EXEC_LIVE_CONFIRM=yes is set: two switches, so a
typo cannot route real orders.
"""

import json
import os
from dataclasses import asdict
from datetime import date
from pathlib import Path
from typing import Protocol

from .models import Account, Position


class Broker(Protocol):
    def account(self) -> Account: ...
    def submit(self, order: dict) -> dict: ...
    def journal(self) -> list[dict]: ...


class PaperBroker:
    """A paper account on disk. Orders are journalled, not filled: fills come later."""

    def __init__(self, path: str | Path, starting_equity: float = 100_000.0):
        self.path = Path(path)
        self.starting_equity = starting_equity

    def _load(self) -> dict:
        if self.path.exists():
            return json.loads(self.path.read_text(encoding="utf-8"))
        eq = self.starting_equity
        return {"equity": eq, "cash": eq, "buying_power": eq, "peak_equity": eq, "day_start_equity": eq,
                "positions": [], "recent_r": [], "halted": False, "journal": []}

    def _save(self, data: dict) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(json.dumps(data, indent=2), encoding="utf-8")

    def account(self) -> Account:
        d = self._load()
        return Account(d["equity"], d["cash"], d["buying_power"], d["peak_equity"], d["day_start_equity"],
                       [Position(**p) for p in d["positions"]], d["recent_r"], d["halted"])

    def submit(self, order: dict) -> dict:
        d = self._load()
        entry = {"date": date.today().isoformat(), "status": "accepted (paper, unfilled)", **order}
        d["journal"].append(entry)
        self._save(d)
        return entry

    def journal(self) -> list[dict]:
        return self._load()["journal"]

    def reset_halt(self) -> None:
        d = self._load()
        d["halted"], d["peak_equity"] = False, d["equity"]
        self._save(d)

    def put_position(self, pos: Position) -> None:
        d = self._load()
        d["positions"] = [p for p in d["positions"] if p["ticker"] != pos.ticker] + [asdict(pos)]
        self._save(d)


def broker_for(policy, data_dir: str | Path, env=None) -> Broker:
    env = os.environ if env is None else env
    if policy.mode == "live":
        if env.get("EXEC_LIVE_CONFIRM") != "yes":
            raise PermissionError("EXEC_MODE=live needs EXEC_LIVE_CONFIRM=yes as well; refusing to trade live.")
        raise NotImplementedError("Live trading is locked: only paper accounts are enabled.")
    if policy.broker == "alpaca":
        from .alpaca import AlpacaBroker

        return AlpacaBroker(env.get("ALPACA_API_KEY_ID", ""), env.get("ALPACA_API_SECRET_KEY", ""),
                            Path(data_dir) / "alpaca_state.json")
    return PaperBroker(Path(data_dir) / "paper_account.json")
