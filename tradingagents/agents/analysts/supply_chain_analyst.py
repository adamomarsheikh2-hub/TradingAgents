"""Supply Chain Analyst: the traded ticker's suppliers, makers, customers and
the geopolitics around them, read as risk to the trade.

The node builds (or reads from today's cache) the chain brief: price moves of
every chain member against the sector, disruption headlines, and geopolitical
headlines. The chain tickers are background only; they are never traded. The
model gets the brief in its prompt and writes one report that ends with two
labelled lines the execution rules read:

    Supply-chain risk: LOW | ELEVATED | HIGH | CRITICAL
    Chain signal: SUPPORTIVE | NEUTRAL | ADVERSE
"""

import logging

from langchain_core.messages import AIMessage
from langchain_core.prompts import ChatPromptTemplate, MessagesPlaceholder

from tradingagents.agents.context import get_instrument_context_from_state, get_language_instruction
from tradingagents.agents.structured import NO_EXTERNAL_TOOLS
from tradingagents.supplychain import parse_labels
from tradingagents.supplychain.scan import build_brief, render_brief

logger = logging.getLogger(__name__)


def _text(content) -> str:
    if isinstance(content, list):
        return "".join(p.get("text", "") if isinstance(p, dict) else str(p) for p in content)
    return content or ""


def create_supply_chain_analyst(llm):
    def supply_chain_analyst_node(state):
        ticker = state["company_of_interest"]
        trade_date = state["trade_date"]
        try:
            brief = build_brief(ticker, trade_date)
        except Exception as exc:   # the run goes on without this report
            logger.warning("chain brief for %s failed: %s", ticker, exc)
            brief = None
        if brief is None:
            report = (f"No supply-chain brief for {ticker}: no chain is mapped or the scan failed.\n\n"
                      "Supply-chain risk: LOW\nChain signal: NEUTRAL")
            return {"messages": [AIMessage(content=report)], "supply_chain_report": report}

        prompt = ChatPromptTemplate.from_messages([
            ("system",
             "You are a helpful AI assistant, collaborating with other assistants."
             " Report what your data supports; another agent decides the trade."
             " Today's date is {current_date}; treat it as 'now'. {instrument_context} " + NO_EXTERNAL_TOOLS +
             "\n{system_message}"),
            MessagesPlaceholder(variable_name="messages"),
        ]).partial(current_date=trade_date, instrument_context=get_instrument_context_from_state(state),
                   system_message=_system_message(ticker, render_brief(brief)))
        messages = prompt.format_messages(messages=state["messages"])

        report = _text(llm.invoke(messages).content).strip()
        if not report:
            logger.warning("Supply Chain Analyst returned nothing for %s; asking once more", ticker)
            report = _text(llm.invoke(messages).content).strip()
        risk, signal = parse_labels(report)
        if not risk or not signal:   # keep the labels the rules read, even when the model forgot them
            report += f"\n\nSupply-chain risk: {risk or 'ELEVATED'}\nChain signal: {signal or 'NEUTRAL'}"
        return {"messages": [AIMessage(content=report)], "supply_chain_report": report}

    return supply_chain_analyst_node


def _system_message(ticker: str, brief_text: str) -> str:
    return f"""You are a supply-chain and geopolitical risk analyst. Your job: judge whether anything happening to {ticker}'s suppliers, manufacturers, customers, peers, or in the geopolitics around them should change how a trade in {ticker} is made. The chain companies below are background only; they are not being traded.

The brief below was collected for you by code: each chain member's price moves (vs the sector benchmark), price flags, and recent headlines that matched disruption words, plus headlines for the chain's geopolitical themes. Headline tags ([severe], [moderate], [positive]) come from keyword matching and are often wrong: read each headline and judge it yourself. Many headlines are noise or old news; say so when they are.

<start_of_brief>
{brief_text}
<end_of_brief>

## How to analyse

1. Find the links that matter most for {ticker}: sole or dominant suppliers (e.g. a foundry, lithography, memory), the biggest customers, and chokepoint regions (Taiwan, China, Korea, the Middle East).
2. For each real disruption or threat: what happened, which link it hits, whether it is current, developing or speculative, how directly it reaches {ticker}'s supply or sales, and over what horizon.
3. Read the price action: a supplier or customer falling hard against its sector, or the whole chain moving together, is information. Leaders in the chain moving up is supportive.
4. Geopolitics: export controls, sanctions, tariffs, conflict or blockade risk, and policy changes that reach this chain.
5. Note supportive signals too (strong supplier or customer results, easing controls, capacity expansions).
6. Be calibrated. Do not inflate risk from keyword noise, and do not dismiss a concrete event.

## Output

Write these sections:
- **Chain health**: one or two lines per tier
- **Disruptions and threats**: each with severity, link affected, status (current / developing / speculative), and impact on {ticker}
- **Geopolitics**: what matters for this chain now
- **Supportive signals**
- **What would change this view**
- A Markdown table: link | signal | direction for {ticker} | evidence

End with exactly these two lines, nothing after them:
Supply-chain risk: <LOW, ELEVATED, HIGH or CRITICAL>
Chain signal: <SUPPORTIVE, NEUTRAL or ADVERSE>

Levels:
- CRITICAL: a concrete, current event that is already disrupting {ticker}'s supply or blocking its sales in the near term (e.g. an export ban in force on its main product, a key fab or supplier down, a blockade).
- HIGH: a credible, developing threat with direct exposure that is likely to hit within weeks (e.g. controls announced but not yet in force, a key supplier warning on output).
- ELEVATED: real stress in the chain or the region, but indirect, uncertain, or already priced.
- LOW: nothing in the chain that should change the trade.
Chain signal is the net direction the chain points for {ticker}'s price: SUPPORTIVE, NEUTRAL or ADVERSE.
{get_language_instruction()}"""
