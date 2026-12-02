// Every agent the system runs: team, colour, role and where its work goes next.
// The single place to edit when an agent is added or renamed.

export const TEAMS = [
  { key: "analysts", name: "Analyst desk", blurb: "Gather the evidence, in parallel." },
  { key: "research", name: "Research", blurb: "Bull and bear argue it out; the manager rules." },
  { key: "trading", name: "Trading", blurb: "Turns the plan into a concrete trade." },
  { key: "risk", name: "Risk", blurb: "Challenge the trade from three risk appetites." },
  { key: "portfolio", name: "Portfolio", blurb: "Makes the final call." },
];

export const AGENTS = [
  { name: "Market Analyst", code: "MKT", team: "analysts", color: "#38bdf8",
    role: "Reads price action and technical indicators (RSI, MACD, moving averages, ATR).",
    next: "Market report goes to the research debate." },
  { name: "News Analyst", code: "NEWS", team: "analysts", color: "#fbbf24",
    role: "Company and macro news, FRED data and prediction-market odds.",
    next: "News report goes to the research debate." },
  { name: "Sentiment Analyst", code: "SENT", team: "analysts", color: "#f472b6",
    role: "StockTwits, Reddit and headline sentiment.",
    next: "Sentiment report goes to the research debate." },
  { name: "Fundamentals Analyst", code: "FUND", team: "analysts", color: "#a78bfa",
    role: "Financial statements, valuation and insider activity.",
    next: "Fundamentals report goes to the research debate." },
  { name: "Supply Chain Analyst", code: "CHAIN", team: "analysts", color: "#94a3b8",
    role: "Reads the daily chain scan: suppliers, makers, customers and peers (never traded), their price moves against the sector, disruption headlines, and geopolitics. Ends with a supply-chain risk level and chain signal.",
    next: "Report goes to the research and risk debates and the Portfolio Manager; its risk level also gates execution." },
  { name: "Memory Log", code: "MEM", team: "analysts", color: "#94a3b8",
    role: "Settles past decisions and recalls their lessons.",
    next: "Lessons go to the Portfolio Manager." },
  { name: "Bull Researcher", code: "BULL", team: "research", color: "#34d399",
    role: "Argues the case for the trade.",
    next: "Hands the floor to the Bear Researcher." },
  { name: "Bear Researcher", code: "BEAR", team: "research", color: "#f87171",
    role: "Argues the case against the trade.",
    next: "Back to the Bull, or to the Research Manager to rule." },
  { name: "Research Manager", code: "RM", team: "research", color: "#eab308",
    role: "Judges the debate and sets the direction.",
    next: "Investment plan goes to the Trader." },
  { name: "Trader", code: "TRDR", team: "trading", color: "#2dd4bf",
    role: "Proposes action, entry, stop and sizing.",
    next: "Proposal goes to the risk team." },
  { name: "Aggressive Analyst", code: "AGGR", team: "risk", color: "#fb923c",
    role: "Pushes for upside and conviction.",
    next: "Hands the floor to the Conservative Analyst." },
  { name: "Conservative Analyst", code: "CONS", team: "risk", color: "#60a5fa",
    role: "Protects capital; argues for tighter risk.",
    next: "Hands the floor to the Neutral Analyst." },
  { name: "Neutral Analyst", code: "NEUT", team: "risk", color: "#cbd5e1",
    role: "Balances the two sides.",
    next: "Risk debate goes to the Portfolio Manager." },
  { name: "Portfolio Manager", code: "PM", team: "portfolio", color: "#f5d06f",
    role: "Weighs everything and issues the final rating.",
    next: "Final decision: Buy / Overweight / Hold / Underweight / Sell." },
];

export const AGENT = Object.fromEntries(AGENTS.map((a) => [a.name, a]));

export const RATING_TONE = {
  BUY: "pos", OVERWEIGHT: "pos", HOLD: "warn", REVIEW: "warn", UNDERWEIGHT: "neg", SELL: "neg",
};
export const RATINGS = ["BUY", "OVERWEIGHT", "HOLD", "UNDERWEIGHT", "SELL"];
