"""Execution rules: turn the agents' decisions into a day's trading plan.

The agents say which way. This package says whether to act, how big, where
the stop and target sit, and when to get out, with fixed limits in code. See
RULES.md for the rulebook in plain words.
"""

from .broker import PaperBroker, broker_for
from .models import Account, Action, Check, Decision, Market, Position
from .policy import Policy, load_policy
from .scan import daily_plan
