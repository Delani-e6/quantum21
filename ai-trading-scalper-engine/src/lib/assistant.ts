// TALON F.R.I.D.A.Y.-grade desk intelligence & voice planner (safe for both server and client).
// Grounded strictly in TALON's computed OHLCV analysis, scanner, backtest, risk guard, agent ops, and journal.

import {
  Analysis,
  FeedSource,
  INSTRUMENTS,
  MarketCategory,
  TIMEFRAMES,
  categoryLabel,
  clamp,
  feedBadgeLabel,
  fmtPct,
  fmtPrice,
  fmtUsd,
  formatSpreadCost,
  instrument,
  roundTripCostRate,
} from "./engine";
import type {
  AgentEventView,
  AgentLessonView,
  LearningCooldownView,
  ProposalView,
  RegimeSnapshot,
  RiskState,
  WeightLedgerView,
} from "./agents/types";

export type DeskView = "desk" | "scanner" | "lab" | "journal" | "agents";
export type OverlayKey = "ema" | "vwap" | "bb" | "levels" | "plan" | "signals";
export type VoiceStyle = "concise" | "detailed";
export type AssistantProvider = "engine" | "openai" | "gemini";

export type CitationSource =
  | "Chart"
  | "MTF"
  | "Scanner"
  | "Risk Guard"
  | "Agent Ops"
  | "Backtest"
  | "Journal";

export type ToolStep = {
  tool: string;
  citation: CitationSource;
  summary: string;
};

export type MtfRow = {
  timeframe: string;
  role: string;
  score: number;
  confidence: number;
  bias: string;
  lean: string;
  regime: string;
  rsi: number;
  adx: number;
  vwapDist: number;
  structure: string;
  deltaPct: number;
  grade: string;
};

export type TradePayload = {
  symbol: string;
  side: "LONG" | "SHORT";
  timeframe: string;
  entry: number;
  stop: number;
  target: number;
  quantity: number;
  riskAmount: number;
  mode: "LIMIT" | "MARKET";
  confidence: number;
  grade: string;
  thesis: string;
};

export type AssistantAction =
  | { type: "SET_MARKET"; symbol: string; timeframe: string; openDesk?: boolean }
  | { type: "SET_VIEW"; view: DeskView; category?: MarketCategory | "all" }
  | { type: "ADD_ALERT"; symbol: string; price: number; refPrice: number; note: string }
  | { type: "SAVE_TRADE"; trade: TradePayload }
  | { type: "PIN_READ"; symbol: string; timeframe: string; bias: string; confidence: number; grade: string; price: number; summary: string }
  | { type: "COPY_PLAN"; text: string }
  | { type: "SET_RISK"; riskPct: number }
  | { type: "SET_ACCOUNT"; account: number }
  | { type: "SET_ENTRY_MODE"; mode: "LIMIT" | "MARKET" }
  | { type: "SET_OVERLAY"; key: OverlayKey; value: boolean | "toggle" }
  | { type: "REFRESH" };

export type PendingConfirmation = {
  id: string;
  title: string;
  summary: string;
  params: { label: string; value: string }[];
  action: AssistantAction;
  actionLabel: string;
  citations: CitationSource[];
};

export type VoiceMessageItem = {
  id: number | string;
  role: "user" | "assistant";
  text: string;
  speech?: string;
  source: "voice" | "typed" | "brief" | "callout";
  symbol: string;
  timeframe: string;
  actionLabels: string[];
  citations?: CitationSource[];
  createdAt: string;
};

export type ScanSummaryRow = {
  symbol: string;
  label: string;
  short: string;
  category?: MarketCategory;
  source?: FeedSource | string;
  price: number;
  change: number;
  bias: string;
  lean: string;
  grade: string;
  confidence: number;
  score: number;
  passed: number;
  regime: string;
  playbook: string;
  entry: number;
  stop: number;
  tp2: number;
  rr2: number;
};

export type ComparisonItem = {
  symbol: string;
  label: string;
  source: FeedSource | string;
  flowMode: "taker" | "proxy";
  analysis: Analysis;
  htfAgree: number;
  htfTotal: number;
};

export type JournalSnapshot = {
  open: { symbol: string; side: string; entry: number; stop: number; target: number; riskAmount: number; rNow: number | null }[];
  plannedCount: number;
  closedCount: number;
  wins: number;
  netR: number;
  netPnl: number;
  activeAlerts: { symbol: string; condition: string; price: number; note: string }[];
};

export type BacktestSnapshot = {
  strategy: "ema" | "vwap" | "fade";
  name: string;
  count: number;
  winRate: number;
  netR: number;
  grossR: number;
  expectancy: number;
  profitFactor: number;
  maxDd: number;
  avgCostR: number;
};

export type AgentOpsSnapshot = {
  paused: boolean;
  humanInLoop: boolean;
  autoPromote: boolean;
  queue: { queued: number; running: number; completed: number; failed: number; dead_letter: number };
  pipeline: { proposed: number; backtesting: number; approved: number; rejected: number; active: number; retired: number };
  proposals: ProposalView[];
  recentEvents: AgentEventView[];
  regime: RegimeSnapshot | null;
  risk: RiskState | null;
  briefHeadline: string;
  briefText: string;
  lessons: AgentLessonView[];
  weightLedger: WeightLedgerView[];
  cooldowns: LearningCooldownView[];
  lessonCounts: { total: number; active: number; verified: number; superseded: number; cooldownsActive: number };
};

export type FeedMeta = {
  source: FeedSource | string;
  flowMode: "taker" | "proxy";
  hasOrderBook: boolean;
  marketClosed: boolean;
  lastCandleAgeSec: number;
};

const fmtQty = (q: number) =>
  !isFinite(q) ? "—" : q >= 1000 ? q.toLocaleString("en-US", { maximumFractionDigits: 0 }) : q >= 1 ? q.toFixed(3) : q >= 0.01 ? q.toFixed(5) : q.toFixed(7);
const signed = (n: number, d = 2) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(d)}`;

export const SPOKEN_SYMBOL: Record<string, string> = {
  BTCUSDT: "Bitcoin",
  ETHUSDT: "Ethereum",
  SOLUSDT: "Solana",
  XRPUSDT: "X R P",
  BNBUSDT: "B N B",
  DOGEUSDT: "Dogecoin",
  ADAUSDT: "Cardano",
  LINKUSDT: "Chainlink",
  AVAXUSDT: "Avalanche",
  R_75: "Volatility 75",
  R_100: "Volatility 100",
  "1HZ75V": "Volatility 75 one second",
  "1HZ100V": "Volatility 100 one second",
  R_25: "Volatility 25",
  BOOM1000: "Boom 1000",
  CRASH1000: "Crash 1000",
  BOOM500: "Boom 500",
  CRASH500: "Crash 500",
  stpRNG: "Step Index",
  EURUSD: "Euro Dollar",
  GBPUSD: "Pound Dollar",
  USDJPY: "Dollar Yen",
  GBPJPY: "Pound Yen",
  USDCAD: "Dollar Cad",
  PAXGUSDT: "Gold",
  XAGUSD: "Silver",
  US30: "U S 30",
  NAS100: "Nasdaq 100",
  SPX500: "S and P 500",
  USOIL: "U S Oil",
};

export const SPOKEN_TF: Record<string, string> = {
  "1m": "1 minute",
  "3m": "3 minute",
  "5m": "5 minute",
  "15m": "15 minute",
  "1h": "1 hour",
  "4h": "4 hour",
};

const GRADE_RANK: Record<string, number> = { "A+": 5, A: 4, B: 3, C: 2, "—": 0 };

// Order matters: more specific names (e.g. 1HZ75V / "volatility 75 1s") come before R_75.
const SYMBOL_PATTERNS: [string, RegExp][] = [
  ["1HZ75V", /\b(?:1hz75v|v75s|(?:v|vol(?:atility)?|vix)\s*75\s*\(?\s*1\s*s(?:ec(?:ond)?)?\s*\)?)(?!\w)/i],
  ["1HZ100V", /\b(?:1hz100v|v100s|(?:v|vol(?:atility)?|vix)\s*100\s*\(?\s*1\s*s(?:ec(?:ond)?)?\s*\)?)(?!\w)/i],
  ["R_75", /\b(r_?75|v\s*75|v75|vol(?:atility)?\s*75(?:\s*index)?|vix\s*75|vix75)\b/i],
  ["R_100", /\b(r_?100|v\s*100|v100|vol(?:atility)?\s*100(?:\s*index)?|vix\s*100|vix100)\b/i],
  ["R_25", /\b(r_?25|v\s*25|v25|vol(?:atility)?\s*25(?:\s*index)?|vix\s*25|vix25)\b/i],
  ["BOOM1000", /\b(boom\s*1000|boom1000|boom\s+one\s+thousand|b\s*1000)\b/i],
  ["CRASH1000", /\b(crash\s*1000|crash1000|crash\s+one\s+thousand|c\s*1000)\b/i],
  ["BOOM500", /\b(boom\s*500|boom500|boom\s+five\s+hundred|b\s*500)\b/i],
  ["CRASH500", /\b(crash\s*500|crash500|crash\s+five\s+hundred|c\s*500)\b/i],
  ["stpRNG", /\b(stprng|step\s+index)\b/i],
  ["EURUSD", /\b(frxeurusd|eur\s*\/\s*usd|eurusd|eur\s+usd|euro\s*(?:dollar|usd))\b/i],
  ["GBPUSD", /\b(frxgbpusd|gbp\s*\/\s*usd|gbpusd|gbp\s+usd|pound\s*(?:dollar|usd)|cable)\b/i],
  ["USDJPY", /\b(frxusdjpy|usd\s*\/\s*jpy|usdjpy|usd\s+jpy|dollar\s*yen)\b/i],
  ["GBPJPY", /\b(frxgbpjpy|gbp\s*\/\s*jpy|gbpjpy|gbp\s+jpy|pound\s*yen)\b/i],
  ["USDCAD", /\b(frxusdcad|usd\s*\/\s*cad|usdcad|usd\s+cad|dollar\s*cad|loonie)\b/i],
  ["XAGUSD", /\b(frxxagusd|xag\s*\/\s*usd|xagusd|xag\s+usd|xag|silver)\b/i],
  ["PAXGUSDT", /\b(gold|paxg|paxgusdt|xau\s*\/\s*usd|xauusd|xau|x\s+a\s+u)\b/i],
  ["US30", /\b(otc_?dji|us\s*30|us30|dow\s*jones|dow|wall\s*street\s*30|djia)\b/i],
  ["NAS100", /\b(otc_?ndx|nas\s*100|nas100|nasdaq(?:\s*100)?|us\s*tech\s*100|ustec|ndx)\b/i],
  ["SPX500", /\b(otc_?spc|spx\s*500|spx500|spx|s\s*(?:&|and)\s*p\s*500|us\s*500|us500)\b/i],
  ["USOIL", /\b(us\s*oil|usoil|wti(?:\s*crude)?|crude\s*oil|crude|\boil\b)\b/i],
  ["BTCUSDT", /\b(bitcoin|btcusdt|btc|b\s+t\s+c)\b/i],
  ["ETHUSDT", /\b(ethereum|ether|ethusdt|eth|e\s+t\s+h)\b/i],
  ["SOLUSDT", /\b(solana|solusdt|sol)\b/i],
  ["XRPUSDT", /\b(ripple|xrpusdt|xrp|x\s+r\s+p)\b/i],
  ["BNBUSDT", /\b(binance coin|bnbusdt|bnb|b\s+n\s+b)\b/i],
  ["DOGEUSDT", /\b(dogecoin|doge coin|dogeusdt|doge)\b/i],
  ["ADAUSDT", /\b(cardano|adausdt|ada)\b/i],
  ["LINKUSDT", /\b(chainlink|chain link|linkusdt)\b|(?<!\ba\s)(?<!\bthe\s)\blink\b(?!\s+(to|for|with|between)\b)/i],
  ["AVAXUSDT", /\b(avalanche|avaxusdt|avax)\b/i],
];

export function extractCategory(q: string): MarketCategory | null {
  if (/\b(deriv|synthetic|synthetics|boom and crash|volatility ind(?:ex|ices))\b/i.test(q)) return "deriv";
  if (/\b(forex|fx|currenc(?:y|ies)|majors)\b/i.test(q)) return "forex";
  if (/\b(indices|indexes|metals|commodit(?:y|ies)|equit(?:y|ies)|stock indices)\b/i.test(q)) return "indices";
  if (/\b(crypto|cryptos|coins|altcoins|binance)\b/i.test(q)) return "crypto";
  return null;
}

const TF_PATTERNS: [string, RegExp][] = [
  ["15m", /\b(15\s*m(?:in(?:ute)?s?)?|fifteen[\s-]*min(?:ute)?s?)\b/i],
  ["4h", /\b(4\s*h(?:r|our)?s?|four[\s-]*hours?)\b/i],
  ["3m", /\b(3\s*m(?:in(?:ute)?s?)?|three[\s-]*min(?:ute)?s?)\b/i],
  ["5m", /\b(5\s*m(?:in(?:ute)?s?)?|five[\s-]*min(?:ute)?s?)\b/i],
  ["1h", /\b(1\s*h(?:r|our)?s?|one[\s-]*hour|hourly)\b/i],
  ["1m", /\b(1\s*m(?:in(?:ute)?s?)?|one[\s-]*min(?:ute)?)\b/i],
];

export function stripWakeWord(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:hey|hi|hello|ok|okay|yo)\s+(?:talon|friday|f\.?r\.?i\.?d\.?a\.?y\.?)[,.\s!:-]*/i, "")
    .replace(/^(?:talon|friday|f\.?r\.?i\.?d\.?a\.?y\.?)[,.\s!:-]+/i, "")
    .trim();
}

export function extractAllSymbols(q: string): string[] {
  const hits: { sym: string; index: number }[] = [];
  let masked = q;
  for (const [sym, re] of SYMBOL_PATTERNS) {
    const m = masked.match(re);
    if (m && m.index !== undefined) {
      hits.push({ sym, index: m.index });
      masked = masked.slice(0, m.index) + " ".repeat(m[0].length) + masked.slice(m.index + m[0].length);
    }
  }
  hits.sort((a, b) => a.index - b.index);
  return Array.from(new Set(hits.map((h) => h.sym)));
}

export function extractSymbol(q: string): string | null {
  return extractAllSymbols(q)[0] ?? null;
}

export function extractTimeframe(q: string): string | null {
  const cleaned = q.replace(/\$\s*\d+(?:\.\d+)?\s*m\b/gi, "");
  for (const [tf, re] of TF_PATTERNS) {
    if (re.test(cleaned)) return tf;
  }
  return null;
}

function parseNumberToken(raw: string, suffix?: string): number | null {
  const n = Number(raw.replace(/,/g, ""));
  if (!isFinite(n) || n <= 0) return null;
  const s = (suffix ?? "").toLowerCase();
  if (s === "k" || s === "thousand") return n * 1000;
  if (s === "m" || s === "million") return n * 1_000_000;
  return n;
}

export function extractAlertPrice(q: string): number | null {
  const cleaned = q
    .replace(/\b(?:vol(?:atility)?|vix|boom|crash|nas(?:daq)?|spx|us|wall\s*street|s\s*(?:&|and)\s*p)\s*\d+\b/gi, "")
    .replace(/\b(?:1hz75v|1hz100v|r_?75|r_?100|r_?25|v75s?|v100s?|v25|b1000|b500|c1000|c500|us30|nas100|spx500)\b/gi, "")
    .replace(/\b(?:15|5|3|1)\s*m(?:in(?:ute)?s?)?\b/gi, "")
    .replace(/\b(?:1|4)\s*h(?:r|our)?s?\b/gi, "")
    .replace(/\b(?:tp|r|s)\s*[123]\b/gi, "")
    .replace(/\bema\s*(?:9|21|50)\b/gi, "");
  const m = cleaned.match(
    /\b(?:at|to|hits?|reaches?|crosses?|touches?|breaks?|above|below|under|over|around|near|for)\s+\$?\s*(\d[\d,]*(?:\.\d+)?)\s*(k|thousand|m|million)?\b/i,
  );
  if (m) return parseNumberToken(m[1], m[2]);
  const dollar = cleaned.match(/\$\s*(\d[\d,]*(?:\.\d+)?)\s*(k|thousand)?\b/i);
  if (dollar) return parseNumberToken(dollar[1], dollar[2]);
  return null;
}

export function extractRiskPct(q: string): number | null {
  if (/\bhalf\s+(?:a\s+)?percent\b/i.test(q)) return 0.5;
  if (/\bquarter\s+(?:of\s+a\s+)?percent\b/i.test(q)) return 0.25;
  const wordMap: Record<string, number> = { one: 1, two: 2, three: 3 };
  const wm = q.match(/\b(one|two|three)\s*(?:percent|%)\b/i);
  if (wm) return wordMap[wm[1].toLowerCase()];
  const m =
    q.match(/\b(\d+(?:\.\d+)?)\s*(?:%|percent\b)/i) ??
    q.match(/\brisk(?:\s+(?:per\s+trade|to|at|of))+\s+(\d+(?:\.\d+)?)\b/i);
  if (!m) return null;
  const n = Number(m[1]);
  if (!isFinite(n) || n <= 0) return null;
  return clamp(Math.round(n * 4) / 4, 0.25, 3);
}

function extractAccountSize(q: string): number | null {
  const m = q.match(/\b(?:account(?:\s+size|\s+balance)?|balance|capital)\s*(?:to|at|is|=|of)?\s*\$?\s*(\d[\d,]*(?:\.\d+)?)\s*(k|thousand|m|million)?\b/i);
  if (!m) return null;
  const n = parseNumberToken(m[1], m[2]);
  if (!n) return null;
  return clamp(Math.round(n), 100, 10_000_000);
}

function extractProposalId(q: string): number | null {
  const m = q.match(/\b(?:proposal|strategy)\s*#?\s*(\d+)\b/i) ?? q.match(/#(\d+)\b/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export type ParsedIntent = {
  clean: string;
  lower: string;
  mentionedSymbol: string | null;
  mentionedSymbols: string[];
  mentionedCategory: MarketCategory | null;
  mentionedTf: string | null;
  requestedRiskPct: number | null;
  requestedProposalId: number | null;
  wantsSwitch: boolean;
  needsCompare: boolean;
  needsScan: boolean;
  needsBacktest: boolean;
  backtestStrategy: "ema" | "vwap" | "fade" | null;
  needsJournal: boolean;
  needsMtf: boolean;
  needsRiskAudit: boolean;
  needsAgentOps: boolean;
  needsLearning: boolean;
  isBrief: boolean;
  isHighImpactWrite: boolean;
};

export function parseVoiceIntent(raw: string): ParsedIntent {
  const clean = stripWakeWord(raw);
  const lower = clean.toLowerCase();
  const mentionedSymbols = extractAllSymbols(lower);
  const mentionedSymbol = mentionedSymbols[0] ?? null;
  const mentionedCategory = extractCategory(lower);
  const mentionedTf = extractTimeframe(lower);
  const requestedRiskPct = extractRiskPct(lower);
  const requestedProposalId = extractProposalId(lower);

  const isAlertCreate =
    /\b(set|add|create|arm|put|place|make)\b.*\balerts?\b/.test(lower) ||
    /\b(alert|notify|ping|remind)\s+me\b/.test(lower) ||
    /^alerts?\s+(?:at|for|on|when|if|above|below)\b/.test(lower);

  const isHighImpactWrite =
    /\b(open|take|enter|execute|place)\b.*\bpaper\s+(?:trade|long|short|buy|sell|position)\b/.test(lower) ||
    /\b(save|log|record|journal|add)\b.*\b(this )?(plan|trade|setup|limit)\b/.test(lower);

  const isPriceOnly = /\b(what(?:'s| is) the price|price of|how much is|where is .* trading)\b/.test(lower);
  const hasSwitchVerb = /\b(switch|open|show|load|pull up|go to|change|select|check|look at|bring up|jump to|move to|put on)\b/.test(lower);

  let strippedBare = lower;
  for (const [, re] of SYMBOL_PATTERNS) strippedBare = strippedBare.replace(re, " ");
  strippedBare = strippedBare
    .replace(/\b(usdt|usd|jpy|gbp|eur|cad|index|on|the|chart|please|timeframe|clock|15|5|3|1|4|m|min|minute|minutes|h|hr|hour|hours|one|three|five|fifteen|four|hourly)\b/gi, "")
    .replace(/[^a-z0-9]/g, "");
  const isBareMarket = !!(mentionedSymbol || mentionedTf) && strippedBare.length === 0;

  const needsCompare =
    mentionedSymbols.length >= 2 ||
    (/\b(compare|versus|vs\.?|better setup|between)\b/.test(lower) && mentionedSymbols.length >= 1);

  const wantsSwitch =
    !isAlertCreate &&
    !isPriceOnly &&
    !needsCompare &&
    !isHighImpactWrite &&
    !!(mentionedSymbol || mentionedTf) &&
    (hasSwitchVerb || isBareMarket || (!!mentionedTf && !mentionedSymbol && /\b(timeframe|chart|clock)\b/.test(lower)));

  const needsScan =
    /\b(scanner|scan|best setup|top setup|strongest setup|best trade|what should i trade|anything (?:good|moving|tradeable|clean|setting up)|any (?:good )?(?:setups|longs|shorts|buys|sells|trades|signals)|all (?:\d+ |ten |thirty )?markets|the board|market breadth|biggest mover|moving (?:the )?most|which (?:coin|market|pair|index)|rank(?:ed)?)\b/.test(lower) ||
    (!mentionedSymbol && !!mentionedCategory && /\b(show|open|list|check|view|top|best)\b.*\b(markets?|pairs?|indices|indexes|synthetics|metals|setups?)\b/.test(lower));

  const needsBacktest =
    /\b(backtest|back test|replay|lab|historical|does this (?:strategy|setup|work)|win rate of|test (?:this|ema|vwap|rsi|fade|mean reversion))\b/.test(lower) &&
    !/\bmy win rate\b/.test(lower) &&
    !/\b(proposal|gate|rejected|approved|failed gate)\b/.test(lower);

  const backtestStrategy: "ema" | "vwap" | "fade" | null =
    /\bvwap\b/.test(lower) ? "vwap" : /\b(fade|mean[\s-]*reversion|rsi|bollinger|range)\b/.test(lower) ? "fade" : /\bema|cross|trend\b/.test(lower) ? "ema" : null;

  const needsJournal =
    /\b(journal|my trades|open trades|open positions|my positions|working trades|planned trades|p\s*&?\s*l|pnl|profit and loss|my win rate|my stats|my performance|how am i doing|my alerts|active alerts|list alerts|any alerts|show alerts|armed alerts|how many alerts)\b/.test(lower) &&
    !isHighImpactWrite;

  const needsAgentOps =
    /\b(agents?|agent ops|strategy lab|proposals?|pipeline|coordinator|approved strateg\w*|active strateg\w*|rejected strateg\w*|backtest gates?|dead[\s-]*letter|agent queue|agent status|regime shift|why did .* (?:fail|pass|reject|approve))\b/.test(lower) &&
    !/\b(backtest this|replay this|run a backtest)\b/.test(lower);

  const needsRiskAudit =
    isHighImpactWrite ||
    /\b(size|sizing|position|leverage|how much|risk guard|veto|stand[\s-]*down|can i (?:take|open|enter|trade)|cost drag|spread drag|exposure|daily loss|cooldown)\b/.test(lower);

  const needsLearning =
    /\b(mistakes?|lesson|lessons|evolve[d]?|evolution|self[\s-]*learn\w*|learning loop|learning ledger|lesson ledger|mistake ledger|weight ledger|cooldown|cooldowns|what did (?:you|talon|the (?:system|desk)) learn\w*|what have (?:you|talon) learned\w*|how (?:has|have) (?:your|its) rules? (?:evolve|changed|improved)|what changed|why did .* (?:veto|reject|fail|reject))\b/i.test(lower) &&
    !isHighImpactWrite &&
    !/\b(backtest this|replay this|run a backtest)\b/.test(lower);

  const isBrief =
    /\b(brief(?:ing)?|rundown|run down|overview|summar(?:y|ize|ise)|status|read (?:the |this )?(?:chart|tape|market)|what(?:'s| is) (?:the )?(?:call|verdict|signal|read|situation|deal)|give me (?:the |a )?(?:read|update|rundown|brief|call|signal)|how (?:does|is) .* look(?:ing)?|how(?:'s| is) (?:the )?(?:chart|market|tape|it looking)|talk to me|update me|buy or sell|long or short)\b/.test(lower) ||
    isBareMarket;

  const needsMtf =
    isBrief ||
    wantsSwitch ||
    needsCompare ||
    /\b(timeframe|timeframes|higher|htf|multi[\s-]*timeframe|confluence|1h|15m|4h|big(?:ger)? picture|tide|align)\b/.test(lower);

  return {
    clean,
    lower,
    mentionedSymbol,
    mentionedSymbols,
    mentionedCategory,
    mentionedTf,
    requestedRiskPct,
    requestedProposalId,
    wantsSwitch,
    needsCompare,
    needsScan,
    needsBacktest,
    backtestStrategy,
    needsJournal,
    needsMtf,
    needsRiskAudit,
    needsAgentOps,
    needsLearning,
    isBrief,
    isHighImpactWrite,
  };
}

/**
 * FX-aware position sizing: converts quote-currency risk per unit to USD when
 * USD is the base currency (USD/JPY, USD/CAD) or cross-JPY (GBP/JPY).
 */
export function computePositionAudit(
  symbol: string,
  entry: number,
  stop: number,
  account: number,
  riskPct: number,
  usdjpyPrice = 161.3,
) {
  const inst = instrument(symbol);
  const riskUsd = (account * riskPct) / 100;
  const riskDist = Math.max(Math.abs(entry - stop), inst.pipSize * 0.1);
  let quoteToUsd = 1;
  let conversionNote = "";

  if (symbol === "USDJPY" || symbol === "USDCAD") {
    quoteToUsd = 1 / Math.max(entry, 1e-6);
    conversionNote = `${symbol.slice(3)} quote converted to USD at ${fmtPrice(entry, symbol)}`;
  } else if (symbol === "GBPJPY") {
    quoteToUsd = 1 / Math.max(usdjpyPrice, 1);
    conversionNote = `JPY quote converted via USD/JPY ${usdjpyPrice.toFixed(2)}`;
  }

  const usdPerUnitRisk = riskDist * quoteToUsd;
  const qty = riskUsd / Math.max(usdPerUnitRisk, 1e-12);
  const notionalUsd = symbol === "USDJPY" || symbol === "USDCAD" ? qty : qty * entry * quoteToUsd;
  const leverage = notionalUsd / Math.max(account, 1);
  const costRate = roundTripCostRate(symbol);
  const estCostUsd = notionalUsd * costRate;
  const costR = estCostUsd / Math.max(riskUsd, 1e-6);
  const stopPips = riskDist / Math.max(inst.pipSize, 1e-9);
  const spreadTxt = formatSpreadCost(symbol, entry);

  return {
    riskUsd,
    riskDist,
    qty,
    notionalUsd,
    leverage,
    costRate,
    estCostUsd,
    costR,
    stopPips,
    pipUnit: inst.pipUnit,
    spreadTxt,
    conversionNote,
  };
}

/** Formats directional signal cleanly: BUY / SELL / NO TRADE. */
export function signalWord(bias: string): "BUY" | "SELL" | "NO TRADE" {
  if (bias === "LONG") return "BUY";
  if (bias === "SHORT") return "SELL";
  return "NO TRADE";
}

/** Converts compact trading-terminal text into natural, crisp F.R.I.D.A.Y. speech for TTS. */
export function toSpokenText(input: string): string {
  let s = input
    // Strip markdown formatting before verbalization
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/#+\s*/g, "")
    .replace(/^\s*[-*•▸▶]\s+/gm, "");

  // Replace pair labels first (longest first so "V75 (1s)" wins over "V75")
  const byLen = [...INSTRUMENTS].sort((a, b) => b.label.length - a.label.length);
  for (const inst of byLen) {
    const spoken = SPOKEN_SYMBOL[inst.symbol] ?? inst.name;
    const escaped = inst.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    s = s.replace(new RegExp(escaped, "g"), spoken);
    if (inst.symbol !== inst.label) {
      const symEsc = inst.symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      s = s.replace(new RegExp(`\\b${symEsc}\\b`, "g"), spoken);
    }
  }

  s = s
    .replace(/\bXAU\b/g, "Gold")
    .replace(/\bXAG\b/g, "Silver")
    .replace(/\bCLV\b/g, "C L V")
    .replace(/\bRNG\b/g, "R N G")
    .replace(/\bBTC\b/g, "Bitcoin")
    .replace(/\bETH\b/g, "Ethereum")
    .replace(/\bSOL\b/g, "Solana")
    .replace(/\bXRP\b/g, "X R P")
    .replace(/\bBNB\b/g, "B N B")
    .replace(/\bDOGE\b/g, "Doge")
    .replace(/\bADA\b/g, "Cardano")
    .replace(/\bAVAX\b/g, "Avalanche")
    .replace(/\bPAXG\b/g, "Pax Gold")
    // Feed badges & caveats
    .replace(/\bDERIV WS\b/g, "Deriv WebSocket")
    .replace(/\bPROXY FLOW\b/gi, "proxy flow")
    .replace(/\bSIM FEED\b/gi, "simulated feed")
    .replace(/\bL2\b/g, "level 2")
    .replace(/\bBINANCE\b/g, "Binance")
    .replace(/\bYAHOO\b/g, "Yahoo")
    // Grades
    .replace(/\bA\+/g, "A plus")
    // Price ranges like 43,900.5–43,950.2
    .replace(/(\d[\d,.]*)\s*[–—]\s*(\d[\d,.]*)/g, "$1 to $2")
    // Currency signs
    .replace(/[−-]\$(\d[\d,.]*)/g, (_, n: string) => `minus $${n}`)
    .replace(/\+\$(\d[\d,.]*)/g, (_, n: string) => `plus $${n}`)
    .replace(/\bEst\./g, "Estimated")
    .replace(/\bbps\b/gi, "basis points")
    .replace(/\bpts\b/gi, "points")
    // Scores & fractions
    .replace(/([+−-]?\d+)\/100\b/g, "$1 out of 100")
    .replace(/\b(\d+)\/(\d+)\b/g, "$1 of $2")
    // R-multiples
    .replace(/\+(\d+(?:\.\d+)?)R\b/g, "plus $1 R")
    .replace(/[−-](\d+(?:\.\d+)?)R\b/g, "minus $1 R")
    .replace(/\b(\d+(?:\.\d+)?)R\b/g, "$1 R")
    // Percentages & signed numbers
    .replace(/\+(\d+(?:\.\d+)?)%/g, "plus $1 percent")
    .replace(/[−-](\d+(?:\.\d+)?)%/g, "minus $1 percent")
    .replace(/(\d+(?:\.\d+)?)%/g, "$1 percent")
    .replace(/([−])(\d)/g, "minus $2")
    .replace(/(^|[\s(])-(\d)/g, "$1minus $2")
    .replace(/(^|[\s(])\+(\d)/g, "$1plus $2")
    // Multipliers
    .replace(/(\d+(?:\.\d+)?)\s*×/g, "$1 times")
    // Timeframes
    .replace(/\b15m\b/g, "15-minute")
    .replace(/\b5m\b/g, "5-minute")
    .replace(/\b3m\b/g, "3-minute")
    .replace(/\b1m\b/g, "1-minute")
    .replace(/\b1[hH]\b/g, "1-hour")
    .replace(/\b4[hH]\b/g, "4-hour")
    .replace(/\b24[hH]\b/g, "24-hour")
    // Trading shorthand
    .replace(/\bHH\s*\/\s*HL\b/g, "higher highs and higher lows")
    .replace(/\bLH\s*\/\s*LL\b/g, "lower highs and lower lows")
    .replace(/\bSL\b/g, "stop loss")
    .replace(/\bTP1\b/g, "T P 1")
    .replace(/\bTP2\b/g, "T P 2")
    .replace(/\bTP3\b/g, "T P 3")
    .replace(/\bR([1-4])\b/g, "R $1")
    .replace(/\bS([1-4])\b/g, "S $1")
    .replace(/\bVWAP\b/g, "V-wap")
    .replace(/\bEMA(\d+)\b/g, "E M A $1")
    .replace(/\bEMA\b/g, "E M A")
    .replace(/\bEMAs\b/g, "E M As")
    .replace(/\bRSI\b/g, "R S I")
    .replace(/\bADX\b/g, "A D X")
    .replace(/\bATR\b/g, "A T R")
    .replace(/\bMACD\b/g, "Mac D")
    .replace(/\bHTF\b/g, "higher timeframe")
    .replace(/\bOOS\b/g, "out of sample")
    .replace(/\bPF\b/g, "profit factor")
    .replace(/\bDD\b/g, "drawdown")
    .replace(/\bP&L\b/g, "P and L")
    .replace(/\bFOMC\b/g, "F O M C")
    .replace(/\bCPI\b/g, "C P I")
    .replace(/\b9\s*\/\s*21\s*\/\s*50\b/g, "9, 21, and 50")
    .replace(/\bEMA\/VWAP\b/g, "E M A and V-wap")
    .replace(/\bΔ\s*/g, "delta ")
    .replace(/\b(\d+)W\s*\/\s*(\d+)L\b/g, "$1 wins and $2 losses")
    .replace(/~/g, "about ")
    .replace(/≥/g, "at or above ")
    .replace(/≤/g, "at or below ")
    .replace(/→/g, " to ")
    .replace(/\s*·\s*/g, ", ")
    .replace(/\s*[—–]\s*/g, ", ")
    .replace(/\s*\/\s*/g, " and ")
    .replace(/["“”]/g, "")
    .replace(/\s{2,}/g, " ")
    .replace(/,\s*,+/g, ",")
    .trim();
  return s;
}

/** Splits spoken text into crisp sentence chunks to avoid Chrome's ~15s TTS freeze bug. */
export function splitSpeechChunks(text: string, maxLen = 190): string[] {
  const clean = text.trim();
  if (!clean) return [];
  const sentences = clean.split(/(?<=[.!?])\s+/).filter(Boolean);
  const chunks: string[] = [];
  let buf = "";
  for (const raw of sentences) {
    const s = raw.trim();
    if (!s) continue;
    if (s.length > maxLen) {
      if (buf) { chunks.push(buf); buf = ""; }
      const parts = s.split(/,\s+/);
      let partBuf = "";
      for (const p of parts) {
        const next = partBuf ? `${partBuf}, ${p}` : p;
        if (next.length > maxLen && partBuf) { chunks.push(partBuf); partBuf = p; }
        else partBuf = next;
      }
      if (partBuf) chunks.push(partBuf);
      continue;
    }
    const combined = buf ? `${buf} ${s}` : s;
    if (combined.length > maxLen) {
      chunks.push(buf);
      buf = s;
    } else {
      buf = combined;
    }
  }
  if (buf) chunks.push(buf);
  return chunks;
}

export function buildPlanCopyText(a: Analysis): string {
  const sig = signalWord(a.bias);
  return `${instrument(a.symbol).label} ${a.timeframe} — ${sig} (${a.bias}, grade ${a.grade}, ${a.confidence}% agreement)\nPlay: ${a.playbook.name}\nEntry zone ${fmtPrice(a.plan.entryLow, a.symbol)}–${fmtPrice(a.plan.entryHigh, a.symbol)} · Stop ${fmtPrice(a.plan.stop, a.symbol)} · TP1 ${fmtPrice(a.plan.tp1, a.symbol)} · TP2 ${fmtPrice(a.plan.tp2, a.symbol)} (${a.plan.rr2.toFixed(1)}R) · TP3 ${fmtPrice(a.plan.tp3, a.symbol)}\nTrigger: ${a.plan.trigger}\nInvalidation: ${a.plan.invalidation}`;
}

function feedCaveatText(feed?: FeedMeta): string {
  if (!feed) return "";
  const badge = feedBadgeLabel(feed.source);
  const flowNote = feed.flowMode === "proxy" ? "PROXY FLOW" : "L2 taker flow";
  const delay =
    feed.source === "YAHOO" && feed.lastCandleAgeSec > 180
      ? `, delayed ~${Math.max(1, Math.round(feed.lastCandleAgeSec / 60))}m`
      : feed.marketClosed
      ? ", venue between sessions"
      : "";
  return ` Feed: ${badge} (${flowNote}${delay}).`;
}

/** F.R.I.D.A.Y.-cadence briefing: verdict and headline number first, concise rationale second. */
export function buildBriefing(a: Analysis, mtf: MtfRow[], style: VoiceStyle = "concise", feed?: FeedMeta): string {
  const label = instrument(a.symbol).label;
  const p = a.plan;
  const sig = signalWord(a.bias);
  const htf = mtf.filter((m) => ["15m", "1h", "4h"].includes(m.timeframe));
  const htfAgree = htf.filter((m) => m.lean === a.lean).length;
  const htfNote = htf.length ? ` ${htfAgree}/3 HTF align.` : "";
  const caveat = feedCaveatText(feed);

  if (a.bias === "NO TRADE") {
    const r1 = a.levels.resistances[0]?.price ?? a.price + a.ind.atr;
    const s1 = a.levels.supports[0]?.price ?? a.price - a.ind.atr;
    if (style === "concise") {
      return `Stand down on ${label} ${a.timeframe} at ${fmtPrice(a.price, a.symbol)} — no trade. Score ${signed(a.score, 0)}/100, ${a.confidence}% agreement, ${a.passed}/7 checks in ${a.regime.toLowerCase()}.${htfNote} Watch ${fmtPrice(r1, a.symbol)} above or ${fmtPrice(s1, a.symbol)} below.${caveat}`;
    }
    return `No trade on ${label} ${a.timeframe} (${fmtPrice(a.price, a.symbol)}). Score ${signed(a.score, 0)}/100, ${a.confidence}% agreement, ${a.passed}/7 checks in ${a.regime.toLowerCase()}.${htfNote} Key triggers: ${fmtPrice(r1, a.symbol)} resistance, ${fmtPrice(s1, a.symbol)} support. ATR ${a.ind.atrPct.toFixed(2)}%, ${a.session.name.toLowerCase()}.${caveat}`;
  }

  const chaseNote = p.isChase ? ` Stretched ${p.distanceAtr.toFixed(1)} ATR past zone — wait for the limit.` : "";
  if (style === "concise") {
    return `${sig} bias on ${label} ${a.timeframe} at ${fmtPrice(a.price, a.symbol)} — grade ${a.grade}, ${a.confidence}% agreement (${signed(a.score, 0)}/100), ${a.passed}/7 checks. Limit ${fmtPrice(p.entry, a.symbol)}, stop ${fmtPrice(p.stop, a.symbol)}, TP1 ${fmtPrice(p.tp1, a.symbol)}, TP2 ${fmtPrice(p.tp2, a.symbol)} (${p.rr2.toFixed(1)}R).${htfNote}${chaseNote}${caveat}`;
  }
  return `${sig} signal on ${label} ${a.timeframe} (${fmtPrice(a.price, a.symbol)}) — grade ${a.grade}, ${a.confidence}% agreement, score ${signed(a.score, 0)}/100, ${a.passed}/7 checks in ${a.regime.toLowerCase()}.${htfNote} ${a.playbook.name}: zone ${fmtPrice(p.entryLow, a.symbol)}–${fmtPrice(p.entryHigh, a.symbol)}, stop ${fmtPrice(p.stop, a.symbol)} (${p.riskPct.toFixed(2)}%), TP1 ${fmtPrice(p.tp1, a.symbol)}, TP2 ${fmtPrice(p.tp2, a.symbol)} (${p.rr2.toFixed(1)}R), TP3 ${fmtPrice(p.tp3, a.symbol)}. RSI ${a.ind.rsi.toFixed(0)}, ${a.flowMode === "proxy" ? "proxy delta" : "taker delta"} ${signed(a.ind.deltaPct, 0)}%, ATR ${a.ind.atrPct.toFixed(2)}%.${chaseNote}${caveat}`;
}

/** Shared chart Q&A used by both the inline desk analyst and TALON Voice. */
export function answerQuestion(
  raw: string,
  a: Analysis,
  mtf: MtfRow[],
  account: number,
  riskPct: number,
  style: VoiceStyle = "detailed",
  feed?: FeedMeta,
  riskState?: RiskState | null,
  usdjpyPrice?: number,
): string {
  const q = stripWakeWord(raw).toLowerCase();
  const p = a.plan, i = a.ind, label = instrument(a.symbol).label;
  const sig = signalWord(a.bias);
  const leanWord = a.lean === "LONG" ? "BUY" : "SELL";
  const dir = a.lean === "LONG" ? "long" : "short";
  const htf = mtf.filter((m) => ["15m", "1h", "4h"].includes(m.timeframe));
  const htfAgree = htf.filter((m) => m.lean === a.lean).length;
  const brief = style === "concise";

  if (/news|fundamental|fed|cpi|fomc|earnings|macro/.test(q)) {
    return brief
      ? `No news feed attached — this read is strictly price, volatility, and ${a.flowMode === "proxy" ? "CLV proxy flow" : "taker flow"}. Check the economic calendar before scalping ${label} around CPI or FOMC.`
      : `TALON runs strictly on live price, structure, and ${a.flowMode === "proxy" ? "CLV proxy flow" : "taker order flow"} with no macro news feed. Verify the economic calendar before engaging ${label} into CPI, NFP, or FOMC windows.`;
  }
  if (/chase|fomo|buy now|enter now|market now|enter at market|miss/.test(q)) {
    if (p.isChase) {
      return brief
        ? `Do not chase. ${label} at ${fmtPrice(a.price, a.symbol)} is ${p.distanceAtr.toFixed(1)} ATR past the ${leanWord} zone. Rest the limit at ${fmtPrice(p.entry, a.symbol)} with stop ${fmtPrice(p.stop, a.symbol)}, or pass.`
        : `Do not chase. ${label} at ${fmtPrice(a.price, a.symbol)} is ${p.distanceAtr.toFixed(1)} ATR beyond the zone and ${Math.abs(i.vwapDist).toFixed(1)} ATR from VWAP. Entering at market compresses reward-to-risk against the structural stop at ${fmtPrice(p.stop, a.symbol)}. Rest a limit in ${fmtPrice(p.entryLow, a.symbol)}–${fmtPrice(p.entryHigh, a.symbol)} and let price come to you.`;
    }
    return brief
      ? `Within range — price is ${p.distanceAtr.toFixed(2)} ATR from ${fmtPrice(p.entry, a.symbol)}. ${a.bias === "NO TRADE" ? "Verdict is still NO TRADE; wait for confirmation." : `Limit at ${fmtPrice(p.entry, a.symbol)} with stop ${fmtPrice(p.stop, a.symbol)} preserves the edge.`}`
      : `Not a chase: price sits ${p.distanceAtr.toFixed(2)} ATR from the entry zone. ${a.bias === "NO TRADE" ? "However, the verdict is NO TRADE, so wait for confirmation." : `A limit at ${fmtPrice(p.entry, a.symbol)} saves spread and preserves ${p.rr2.toFixed(1)}R to TP2 with stop locked at ${fmtPrice(p.stop, a.symbol)}.`}`;
  }
  if (/\b(checklist|checks|passing|failing|passed|failed)\b/.test(q)) {
    const failed = a.checklist.filter((c) => !c.pass).map((c) => c.label.toLowerCase());
    return failed.length
      ? `${a.passed}/7 checks pass on ${label} ${a.timeframe}. Failing: ${failed.join(", ")}.`
      : `7/7 checks pass on ${label} ${a.timeframe}. Full confluence — keep risk disciplined at ${riskPct}%.`;
  }
  if (/\b(entry and stop|entry & stop|entry.*stop.*target|levels for the trade)\b/.test(q)) {
    return `${sig === "NO TRADE" ? `Conditional ${leanWord}` : sig} on ${label} ${a.timeframe}: zone ${fmtPrice(p.entryLow, a.symbol)}–${fmtPrice(p.entryHigh, a.symbol)}, stop ${fmtPrice(p.stop, a.symbol)} (${p.riskPct.toFixed(2)}%), TP1 ${fmtPrice(p.tp1, a.symbol)}, TP2 ${fmtPrice(p.tp2, a.symbol)} (${p.rr2.toFixed(1)}R), TP3 ${fmtPrice(p.tp3, a.symbol)}.`;
  }
  if (/entry|enter|where do i|when do|trigger|limit/.test(q)) {
    return brief
      ? `Zone ${fmtPrice(p.entryLow, a.symbol)}–${fmtPrice(p.entryHigh, a.symbol)}, centered on ${fmtPrice(p.entry, a.symbol)}. Trigger requires a ${a.timeframe} close holding ${a.lean === "LONG" ? "above" : "below"} it.`
      : `Entry zone: ${fmtPrice(p.entryLow, a.symbol)}–${fmtPrice(p.entryHigh, a.symbol)} (center ${fmtPrice(p.entry, a.symbol)}). ${p.trigger} A heavy-volume slice straight through the zone invalidates the level immediately.`;
  }
  if (/stop|invalid|wrong|fail|exit if|risk.*where/.test(q)) {
    return brief
      ? `Invalidation at ${fmtPrice(p.stop, a.symbol)} — ${p.riskPct.toFixed(2)}% or ${(p.riskDist / i.atr).toFixed(1)}× ATR from entry. Close beyond it ends the trade.`
      : `Stop is ${fmtPrice(p.stop, a.symbol)} (${p.riskPct.toFixed(2)}%, ${(p.riskDist / i.atr).toFixed(1)}× ATR). ${p.invalidation} Early warning: ${a.whatChanges[0].toLowerCase()}.`;
  }
  if (/target|take profit|\btp\b|profit|reward/.test(q)) {
    return brief
      ? `TP1 ${fmtPrice(p.tp1, a.symbol)} (1R, bank half and move stop to breakeven), TP2 ${fmtPrice(p.tp2, a.symbol)} (${p.rr2.toFixed(1)}R main target), TP3 ${fmtPrice(p.tp3, a.symbol)} (2.9R runner).`
      : `Scale out: TP1 at ${fmtPrice(p.tp1, a.symbol)} (1R) takes half off and locks breakeven. TP2 at ${fmtPrice(p.tp2, a.symbol)} (${p.rr2.toFixed(1)}R) is the main target ahead of opposing structure. TP3 at ${fmtPrice(p.tp3, a.symbol)} (2.9R) is runner-only.`;
  }
  if (/\b(warning|warnings|hurt|danger|watch out|go wrong|risks)\b/.test(q)) {
    return brief
      ? `${a.warnings[0]} Flip trigger: ${a.whatChanges[0].toLowerCase()}.`
      : `${a.warnings.slice(0, 2).join(" ")} Flip trigger: ${a.whatChanges[0].toLowerCase()}.`;
  }
  if (/\b(what(?:'s| is) the price|price of|how much is|where is .* trading)\b/.test(q)) {
    return `${label} at ${fmtPrice(a.price, a.symbol)}, ${Math.abs(i.vwapDist).toFixed(1)} ATR ${i.vwapDist >= 0 ? "above" : "below"} VWAP (${fmtPrice(i.vwap, a.symbol)}). ${a.timeframe} signal: ${sig} (${a.confidence}% agreement).${feedCaveatText(feed)}`;
  }
  if (/size|sizing|position|leverage|how much|risk|spread drag|cost drag/.test(q)) {
    const reqRisk = extractRiskPct(q) ?? riskPct;
    const audit = computePositionAudit(a.symbol, p.entry, p.stop, account, reqRisk, usdjpyPrice);
    const guardLine = riskState
      ? riskState.decision === "veto"
        ? ` Risk Guard VETO active: ${riskState.reasons[0]}.`
        : riskState.decision === "downgrade"
        ? ` Risk Guard caution: ${riskState.reasons[0]}.`
        : " Risk Guard clear."
      : "";
    const dragWarn = audit.costR >= 0.25 ? ` High friction: spread eats ${(audit.costR * 100).toFixed(0)}% of 1R.` : "";
    const convTxt = audit.conversionNote ? ` (${audit.conversionNote})` : "";
    return brief
      ? `${reqRisk}% risk (${fmtUsd(audit.riskUsd)}) on ${fmtUsd(account)} sizes to ${fmtQty(audit.qty)} ${instrument(a.symbol).short} — ${fmtUsd(audit.notionalUsd)} notional, ${audit.leverage.toFixed(1)}× leverage${convTxt}. Spread cost ${fmtUsd(audit.estCostUsd)} (${(audit.costR * 100).toFixed(0)}% of 1R, ${audit.spreadTxt}).${dragWarn}${guardLine}`
      : `At ${reqRisk}% risk (${fmtUsd(audit.riskUsd)} on ${fmtUsd(account)}), stop distance ${fmtPrice(audit.riskDist, a.symbol)} (${audit.stopPips.toFixed(1)} ${audit.pipUnit}) sizes to ${fmtQty(audit.qty)} ${instrument(a.symbol).short} — ${fmtUsd(audit.notionalUsd)} notional at ${audit.leverage.toFixed(1)}× leverage${convTxt}. Round-trip friction is ${fmtUsd(audit.estCostUsd)} (${audit.spreadTxt}), which equals ${audit.costR.toFixed(2)}R (${(audit.costR * 100).toFixed(0)}% of stop distance).${dragWarn}${audit.leverage > 5 ? " Leverage exceeds 5× — reduce risk % rather than tightening the stop." : ""}${guardLine}`;
  }
  if (/timeframe|higher|htf|1h|15m|4h|bias.*big|big.*picture|confluence/.test(q)) {
    if (!htf.length) return `Higher-timeframe matrix is syncing. ${a.timeframe} handles execution; 15m owns structure; 1H and 4H hold veto power.`;
    return brief
      ? `${htfAgree}/3 HTF align with ${leanWord}: ${htf.map((m) => `${m.timeframe} ${signalWord(m.bias) === "NO TRADE" ? `neutral (${m.lean === "LONG" ? "buy" : "sell"} lean)` : signalWord(m.bias)}`).join(", ")}. ${htfAgree >= 2 ? "With the tide." : "Counter-trend — take TP1 fast."}`
      : `HTF alignment is ${htfAgree}/3 with ${leanWord}: ${htf.map((m) => `${m.timeframe} leans ${m.lean === "LONG" ? "buy" : "sell"} (${signed(m.score, 0)}/100, ${m.regime.toLowerCase()})`).join("; ")}. ${htfAgree >= 2 ? "Scalping with higher-timeframe order flow." : "Counter-trend scalp — size down, bank TP1 early, do not convert to a swing."}`;
  }
  if (/rsi|momentum|macd|stoch|overbought|oversold/.test(q)) {
    return brief
      ? `RSI ${i.rsi.toFixed(0)}, MACD histogram ${i.macdHist >= 0 ? "positive" : "negative"}, 10-bar travel ${Math.abs(i.roc10).toFixed(1)} ATR ${i.roc10 >= 0 ? "up" : "down"}.`
      : `Momentum (18% weight): RSI ${i.rsi.toFixed(1)}, MACD histogram ${i.macdHist >= 0 ? "positive" : "negative"}, Stochastic %K ${i.stochK.toFixed(0)}, 10-bar impulse ${Math.abs(i.roc10).toFixed(1)} ATR ${i.roc10 >= 0 ? "up" : "down"}.`;
  }
  const qNoVolIndex = q.replace(/\bvolatility\s*(?:25|75|100)\b/g, "");
  if (/\b(volatility|adx|atr|squeeze|chop|regime|bollinger)\b/.test(qNoVolIndex) && !/\b(flow|delta|order\s*book|taker)\b/.test(q)) {
    return `Regime: ${a.regime}. ADX ${i.adx.toFixed(0)}, ATR ${i.atrPct.toFixed(2)}% per ${a.timeframe} bar (${fmtPrice(i.atr, a.symbol)}). ${a.squeeze ? "Bollinger squeeze active — watch the expansion close." : i.adx >= 27 ? "Clean trend strength; favor pullbacks." : "Low trend conviction; avoid mid-range entries."}`;
  }
  if (/\b(candle|pattern|engulfing|pin bar|doji|inside bar)\b/.test(q)) {
    return `Trigger candle (${a.timeframe}): ${a.pattern.name}. ${a.pattern.detail}`;
  }
  if (/vwap|average/.test(q)) {
    return brief
      ? `VWAP ${fmtPrice(i.vwap, a.symbol)}. Price sits ${Math.abs(i.vwapDist).toFixed(2)} ATR ${i.vwapDist >= 0 ? "above" : "below"} — ${Math.abs(i.vwapDist) > 2 ? "stretched, wait for mean reversion." : "workable location."}`
      : `Session VWAP is ${fmtPrice(i.vwap, a.symbol)}; price is ${Math.abs(i.vwapDist).toFixed(2)} ATR ${i.vwapDist >= 0 ? "above" : "below"} it. ${Math.abs(i.vwapDist) > 2 ? "Overextended — chasing into this distance carries poor expectancy." : "Balanced location with clean VWAP invalidation."}`;
  }
  if (/support|resistance|level|liquidity|swing|structure/.test(q)) {
    const r = a.levels.resistances[0], s = a.levels.supports[0];
    return brief
      ? `Structure: ${a.structure.label}. R1 ${r ? `${fmtPrice(r.price, a.symbol)} (${r.touches}×)` : "clear"}, S1 ${s ? `${fmtPrice(s.price, a.symbol)} (${s.touches}×)` : "clear"}.`
      : `Structure reads ${a.structure.label}. Resistance: ${a.levels.resistances.slice(0, 3).map((l) => `${fmtPrice(l.price, a.symbol)} (${l.touches}×, ${l.distanceAtr.toFixed(1)} ATR)`).join(", ") || "none tested"}. Support: ${a.levels.supports.slice(0, 3).map((l) => `${fmtPrice(l.price, a.symbol)} (${l.touches}×, ${l.distanceAtr.toFixed(1)} ATR)`).join(", ") || "none tested"}.`;
  }
  if (/flow|delta|volume|book|order|buyer|seller|spoof/.test(q)) {
    if (a.flowMode === "proxy") {
      return brief
        ? `PROXY FLOW on ${label} (no centralized L2 book): 12-bar CLV delta ${signed(i.deltaPct, 0)}%, cumulative proxy ${i.cvdSlope >= 0 ? "rising" : "falling"}, tick activity ${i.volumeRatio.toFixed(2)}× average.`
        : `${label} uses PROXY FLOW (Close Location Value × tick volume — no centralized L2 order book). 12-bar proxy delta is ${signed(i.deltaPct, 0)}%, cumulative proxy is ${i.cvdSlope >= 0 ? "rising" : "falling"}, and tick activity is ${i.volumeRatio.toFixed(2)}× the 20-bar mean.`;
    }
    return brief
      ? `L2 taker flow on ${label}: 12-bar delta ${signed(i.deltaPct, 0)}% (${i.deltaPct >= 0 ? "buyers" : "sellers"} lead), CVD ${i.cvdSlope >= 0 ? "rising" : "falling"}, volume ${i.volumeRatio.toFixed(2)}× average.`
      : `Binance L2 taker delta over 12 bars is ${signed(i.deltaPct, 0)}% — aggressive ${i.deltaPct >= 0 ? "buyers" : "sellers"} control executed flow. Cumulative delta is ${i.cvdSlope >= 0 ? "rising" : "falling"}, volume ${i.volumeRatio.toFixed(2)}× average. Executed delta carries 14% weight; visible resting depth is context only.`;
  }
  if (/session|time|london|new york|asia/.test(q)) {
    return `${a.session.name} (${a.session.quality} liquidity). ${a.session.note} Current ${a.timeframe} ATR is ${i.atrPct.toFixed(2)}%.`;
  }
  if (/backtest|tested|win rate|does this work|strategy/.test(q)) {
    return `Replay ${label} in Backtest Lab across 1,000 candles with ${formatSpreadCost(a.symbol, a.price)} friction. "${a.playbook.name}" maps closest to ${a.playbook.name.includes("VWAP") ? "VWAP reclaim" : a.playbook.name.includes("Range") ? "RSI mean-reversion" : "EMA trend cross"}.`;
  }
  if (/\b(price|trading at|quote|where is)\b/.test(q)) {
    return `${label} at ${fmtPrice(a.price, a.symbol)}, ${Math.abs(i.vwapDist).toFixed(1)} ATR ${i.vwapDist >= 0 ? "above" : "below"} VWAP. ${a.timeframe} signal: ${sig} (${a.confidence}% agreement).${feedCaveatText(feed)}`;
  }
  if (/short|long|buy|sell|opposite|reverse|flip|change your mind/.test(q) && a.bias !== "NO TRADE") {
    return brief
      ? `Active signal is ${sig} (${signed(a.score, 0)}/100, ${a.passed}/7 checks). Flip trigger: ${a.whatChanges[0].toLowerCase()}.`
      : `Active signal is ${sig} (${dir}, ${signed(a.score, 0)}/100, ${a.passed}/7 checks). Conditions to flip: ${a.whatChanges.join("; ")}.`;
  }
  if (/no trade|stand|wait|skip/.test(q) || (a.bias === "NO TRADE" && !/why|explain|plan|setup/.test(q))) {
    return buildBriefing(a, mtf, style, feed);
  }
  if (/why|explain|reason|score|confiden|grade|call/.test(q)) {
    return brief
      ? `${sig} on ${label} ${a.timeframe} — ${signed(a.score, 0)}/100, ${a.confidence}% agreement, ${a.passed}/7 checks. Top driver: ${a.driversFor[0] ?? "mixed engines."}${a.driversAgainst[0] ? ` Drag: ${a.driversAgainst[0]}` : ""}`
      : `${a.thesis} Supporting: ${a.driversFor[0] ?? "minimal conviction."} Opposing: ${a.driversAgainst[0] ?? "none."} Agreement measures engine consensus, not win probability.`;
  }
  if (/plan|trade|scalp|setup|do/.test(q)) {
    return brief
      ? `${sig === "NO TRADE" ? `Conditional ${leanWord}` : sig} · ${a.playbook.name}. Zone ${fmtPrice(p.entryLow, a.symbol)}–${fmtPrice(p.entryHigh, a.symbol)}, stop ${fmtPrice(p.stop, a.symbol)}, TP1 ${fmtPrice(p.tp1, a.symbol)}, TP2 ${fmtPrice(p.tp2, a.symbol)} (${p.rr2.toFixed(1)}R). ${a.passed}/7 checks.`
      : `${a.playbook.name}: zone ${fmtPrice(p.entryLow, a.symbol)}–${fmtPrice(p.entryHigh, a.symbol)}, stop ${fmtPrice(p.stop, a.symbol)}, TP1 ${fmtPrice(p.tp1, a.symbol)}, TP2 ${fmtPrice(p.tp2, a.symbol)} (${p.rr2.toFixed(1)}R), TP3 ${fmtPrice(p.tp3, a.symbol)}. ${a.passed}/7 checks pass. ${a.warnings[0]}`;
  }
  return buildBriefing(a, mtf, style, feed);
}

export type ResolveContext = {
  raw: string;
  intent: ParsedIntent;
  analysis: Analysis;
  feed: FeedMeta;
  mtf: MtfRow[];
  activeSymbol: string;
  activeTf: string;
  account: number;
  riskPct: number;
  style: VoiceStyle;
  scan?: ScanSummaryRow[];
  comparisons?: ComparisonItem[];
  journal?: JournalSnapshot;
  backtest?: BacktestSnapshot;
  riskState?: RiskState | null;
  tradeGuard?: RiskState | null;
  agentOps?: AgentOpsSnapshot | null;
  usdjpyPrice?: number;
};

function explainLessons(snap: AgentOpsSnapshot, raw: string): string {
  const q = raw.toLowerCase();
  const symbolMentioned = extractSymbol(q);
  const catMentioned = extractCategory(q);
  const target = symbolMentioned ?? null;
  let lessons = snap.lessons;
  if (target) lessons = lessons.filter((l) => l.symbol === target);
  else if (catMentioned) lessons = lessons.filter((l) => l.category === (catMentioned === "indices" ? "indices_metals" : catMentioned));
  const windowDays = /\btoday\b/.test(q) ? 1 : /\b(this|last|past)\s+week\b/.test(q) ? 7 : /\bmonth\b/.test(q) ? 30 : 7;
  const cutoff = Date.now() - windowDays * 86_400_000;
  const recent = lessons.filter((l) => Date.parse(l.createdAt) >= cutoff);
  const scope = target ? instrument(target).label : catMentioned ? categoryLabel(catMentioned) : "all markets";
  const windowLabel = windowDays === 1 ? "today" : windowDays === 7 ? "this week" : "this month";

  if (!recent.length) {
    return `No recorded mistakes on ${scope} ${windowLabel}. The ledger currently holds ${snap.lessonCounts.total} lesson${snap.lessonCounts.total === 1 ? "" : "s"} desk-wide (${snap.lessonCounts.active} active, ${snap.lessonCounts.verified} verified).`;
  }
  const counts = new Map<string, number>();
  for (const l of recent) counts.set(l.failureCode, (counts.get(l.failureCode) ?? 0) + 1);
  const topCode = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  const sample = recent[0];
  return `${recent.length} mistake${recent.length === 1 ? "" : "s"} on ${scope} ${windowLabel}. Dominant failure mode is ${topCode[0].replace(/_/g, " ")} (${topCode[1]} of ${recent.length}). Root cause: ${sample.rootCause} Rule adjustment queued: ${sample.ruleAdjustment}`;
}

function explainEvolution(snap: AgentOpsSnapshot, raw: string): string {
  const applied = snap.weightLedger.filter((w) => w.status === "applied");
  const proposed = snap.weightLedger.filter((w) => w.status === "proposed");
  const decayed = snap.weightLedger.filter((w) => w.status === "decayed");
  const target = extractSymbol(raw.toLowerCase());
  const scoped = target ? snap.weightLedger.filter((w) => w.symbol === target || w.symbol === "*") : snap.weightLedger;
  const head = `Rules have evolved within bounded guardrails: ${applied.length} adjustment${applied.length === 1 ? "" : "s"} applied, ${proposed.length} awaiting more samples, ${decayed.length} decayed from out-of-sample slippage. Ledger adjustments never exceed ±15%, require at least 5 corroborating samples, and never touch Risk Guard limits or promotion gates.`;
  if (!scoped.length) return head;
  const top = scoped[0];
  const cd = snap.cooldowns.length;
  return `${head} Latest: ${top.component} at ${top.adjustmentPct > 0 ? "+" : ""}${top.adjustmentPct.toFixed(1)}% (${top.sampleCount}/5 samples, ${top.status}).${cd ? ` ${cd} advisory cooldown${cd === 1 ? "" : "s"} active.` : ""}`;
}

function explainProposal(p: ProposalView): string {
  const bt = p.latestBacktest;
  if (!bt) return `Proposal #${p.id} "${p.name}" (${p.assetScope} ${p.timeframe}) is ${p.status} with no backtest run completed yet.`;
  const m = bt.metrics;
  const stats = `${m.trades ?? 0} trades, profit factor ${(m.profitFactor ?? 0).toFixed(2)}, expectancy ${signed(m.expectancyR ?? 0, 2)}R, max drawdown ${(m.maxDrawdownPct ?? 0).toFixed(1)}%, OOS ${signed(m.outOfSample?.expectancyR ?? 0, 2)}R`;
  if (bt.passed) {
    return `Proposal #${p.id} "${p.name}" (${p.assetScope} ${p.timeframe}) is ${p.status} — passed all validation gates: ${stats}.`;
  }
  const reasons = bt.rejectionReasons.length ? bt.rejectionReasons.slice(0, 3).join("; ") : "threshold failure";
  return `Proposal #${p.id} "${p.name}" (${p.assetScope} ${p.timeframe}) was ${p.status} — failed gates: ${reasons}. Metrics: ${stats}.`;
}

export function resolveAssistantTurn(ctx: ResolveContext): {
  text: string;
  speech: string;
  actions: AssistantAction[];
  actionLabels: string[];
  citations: CitationSource[];
  pendingConfirmation: PendingConfirmation | null;
  isCommandOnly: boolean;
} {
  const { intent, analysis: a, feed, mtf, style } = ctx;
  const q = intent.lower;
  const actions: AssistantAction[] = [];
  const actionLabels: string[] = [];
  const citationSet = new Set<CitationSource>();
  const cite = (...c: CitationSource[]) => c.forEach((x) => citationSet.add(x));
  const label = instrument(a.symbol).label;
  let account = ctx.account;
  let riskPct = ctx.riskPct;
  let pendingConfirmation: PendingConfirmation | null = null;

  const done = (text: string, isCommandOnly = false) => ({
    text,
    speech: toSpokenText(text),
    actions,
    actionLabels,
    citations: Array.from(citationSet),
    pendingConfirmation,
    isCommandOnly,
  });

  // 0. Help / capabilities
  if (/\b(help|what can you do|commands|how do i use|capabilities)\b/.test(q)) {
    cite("Chart", "Scanner", "Risk Guard", "Agent Ops");
    return done(
      `Ready across all ${INSTRUMENTS.length} live markets. Ask for a brief, compare two instruments, scan Crypto/Deriv/Forex/Indices, audit sizing and Risk Guard vetoes, explain Agent Ops proposals, set alerts, or draft a paper trade plan.`,
      true,
    );
  }

  // 1. Greeting only
  if (/^(hi|hello|hey|yo|good morning|good afternoon|good evening|testing|can you hear me)[.!?\s]*$/.test(q)) {
    cite("Chart");
    return done(
      `Online. Tracking ${label} ${a.timeframe} at ${fmtPrice(a.price, a.symbol)} — ${signalWord(a.bias)} (${a.confidence}% agreement, ${feedBadgeLabel(feed.source)}). What do you need?`,
      true,
    );
  }

  // 2. Refresh feed
  if (/\b(refresh|reload|reconnect)\b.*\b(feed|chart|data|price|desk)?\b/.test(q) && q.split(/\s+/).length <= 5) {
    actions.push({ type: "REFRESH" });
    actionLabels.push("Refreshed feed");
    cite("Chart");
    return done(`Refreshing ${label} ${a.timeframe} and recomputing all 7 engines.`, true);
  }

  // 3. Chart overlay toggles (including Buy/Sell signals!)
  const overlayMatch = q.match(
    /\b(turn on|turn off|enable|disable|show|hide|toggle)\b.*\b(bollinger|bands|vwap|ema|emas|moving averages?|levels|support and resistance|trade plan|plan overlay|signals?|buy and sell|buy\/sell)\b/,
  );
  if (overlayMatch) {
    const verb = overlayMatch[1];
    const target = overlayMatch[2];
    const key: OverlayKey =
      /bollinger|bands/.test(target) ? "bb" :
      /vwap/.test(target) ? "vwap" :
      /ema|moving/.test(target) ? "ema" :
      /signal|buy/.test(target) ? "signals" :
      /level|support/.test(target) ? "levels" : "plan";
    const nice: Record<OverlayKey, string> = {
      bb: "Bollinger bands",
      vwap: "VWAP",
      ema: "EMA 9/21/50",
      levels: "S/R levels",
      plan: "Trade plan",
      signals: "BUY/SELL signals",
    };
    const value: boolean | "toggle" = /toggle/.test(verb) ? "toggle" : /on|enable|show/.test(verb);
    actions.push({ type: "SET_OVERLAY", key, value });
    actionLabels.push(`${nice[key]} ${value === "toggle" ? "toggled" : value ? "ON" : "OFF"}`);
    cite("Chart");
    return done(`${nice[key]} ${value === "toggle" ? "toggled" : value ? "enabled" : "hidden"} on ${label}.`, true);
  }

  // 4. Risk / account / entry mode updates
  if (/\b(set|change|update|make|adjust|lower|raise|cut)\b.*\brisk\b|^risk\s+(?:to\s+)?(?:\d|half|quarter|one|two|three)/.test(q)) {
    const nextRisk = extractRiskPct(q);
    if (nextRisk !== null) {
      riskPct = nextRisk;
      const audit = computePositionAudit(a.symbol, a.plan.entry, a.plan.stop, account, riskPct, ctx.usdjpyPrice);
      actions.push({ type: "SET_RISK", riskPct });
      actionLabels.push(`Risk → ${riskPct}%`);
      cite("Chart", "Risk Guard");
      const guardWarn = ctx.riskState?.decision === "veto" ? ` Risk Guard remains on veto: ${ctx.riskState.reasons[0]}.` : "";
      return done(
        `Risk set to ${riskPct}% (${fmtUsd(audit.riskUsd)} on ${fmtUsd(account)}). ${label} ${a.timeframe} sizes to ${fmtQty(audit.qty)} ${instrument(a.symbol).short} at ${audit.leverage.toFixed(1)}× leverage, spread drag ${(audit.costR * 100).toFixed(0)}% of 1R.${guardWarn}`,
        true,
      );
    }
  }
  if (/\b(set|change|update|make|my)\b.*\b(account|balance|capital)\b/.test(q)) {
    const nextAcc = extractAccountSize(q);
    if (nextAcc !== null) {
      account = nextAcc;
      const riskUsd = (account * riskPct) / 100;
      actions.push({ type: "SET_ACCOUNT", account });
      actionLabels.push(`Account → ${fmtUsd(account)}`);
      cite("Risk Guard");
      return done(`Account updated to ${fmtUsd(account)}. At ${riskPct}% risk, stop-out budget is ${fmtUsd(riskUsd)}.`, true);
    }
  }
  if (/\b(limit mode|use limit|switch to limit)\b/.test(q)) {
    actions.push({ type: "SET_ENTRY_MODE", mode: "LIMIT" });
    actionLabels.push("Mode → LIMIT");
    cite("Chart");
    return done(`Sizing switched to limit mode at ${fmtPrice(a.plan.entry, a.symbol)}.`, true);
  }
  if (/\b(market mode|use market|switch to market)\b/.test(q)) {
    actions.push({ type: "SET_ENTRY_MODE", mode: "MARKET" });
    actionLabels.push("Mode → MARKET");
    cite("Chart");
    return done(`Sizing switched to market mode at ${fmtPrice(a.price, a.symbol)}. Note: you forfeit the pullback level.`, true);
  }

  // 5. Create price alert
  const isAlertCreate =
    /\b(set|add|create|arm|put|place|make)\b.*\balerts?\b/.test(q) ||
    /\b(alert|notify|ping|remind)\s+me\b/.test(q) ||
    /^alerts?\s+(?:at|for|on|when|if|above|below)\b/.test(q);
  if (isAlertCreate) {
    let price: number | null = null;
    let note = `Voice alert on ${a.timeframe}`;
    if (/\b(entry|zone|plan)\b/.test(q)) {
      price = a.plan.entry;
      note = `Entry zone · ${a.timeframe} ${signalWord(a.bias) === "NO TRADE" ? a.lean.toLowerCase() : signalWord(a.bias).toLowerCase()} plan`;
    } else if (/\bvwap\b/.test(q)) {
      price = a.ind.vwap;
      note = `Session VWAP · ${a.timeframe}`;
    } else if (/\b(stop|invalidation)\b/.test(q)) {
      price = a.plan.stop;
      note = `Stop level · ${a.timeframe}`;
    } else if (/\btp\s*1\b|first target/.test(q)) {
      price = a.plan.tp1;
      note = `TP1 (1R) · ${a.timeframe}`;
    } else if (/\btp\s*3\b|runner/.test(q)) {
      price = a.plan.tp3;
      note = `TP3 runner · ${a.timeframe}`;
    } else if (/\btp\s*2\b|target/.test(q)) {
      price = a.plan.tp2;
      note = `TP2 (${a.plan.rr2.toFixed(1)}R) · ${a.timeframe}`;
    } else if (/\bresistance|\br1\b/.test(q)) {
      price = a.levels.resistances[0]?.price ?? a.price + a.ind.atr;
      note = `Resistance R1 · ${a.timeframe}`;
    } else if (/\bsupport|\bs1\b/.test(q)) {
      price = a.levels.supports[0]?.price ?? a.price - a.ind.atr;
      note = `Support S1 · ${a.timeframe}`;
    } else {
      price = extractAlertPrice(q);
    }
    cite("Chart", "Journal");
    if (price && isFinite(price) && price > 0) {
      const cond = price >= a.price ? "above" : "below";
      actions.push({ type: "ADD_ALERT", symbol: a.symbol, price, refPrice: a.price, note });
      actionLabels.push(`Alert · ${instrument(a.symbol).short} ${fmtPrice(price, a.symbol)}`);
      return done(`Alert armed: ${label} crossing ${cond} ${fmtPrice(price, a.symbol)} (${note}). Mark is ${fmtPrice(a.price, a.symbol)}.`, true);
    }
    return done(`Specify a level for ${label} — entry, VWAP, support, resistance, or an explicit price like ${fmtPrice(a.plan.entry, a.symbol)}.`, true);
  }

  // 6. Pin read / copy plan / Risk-Guarded Paper Order & Plan Drafts
  if (/\b(pin|bookmark)\b.*\b(read|analysis|verdict|call|this)\b|\bsave (?:this )?(?:read|analysis|verdict)\b/.test(q)) {
    actions.push({
      type: "PIN_READ",
      symbol: a.symbol,
      timeframe: a.timeframe,
      bias: a.bias,
      confidence: a.confidence,
      grade: a.grade,
      price: a.price,
      summary: a.thesis,
    });
    actionLabels.push(`Pinned ${instrument(a.symbol).short} ${a.timeframe}`);
    cite("Chart", "Journal");
    return done(`Pinned ${label} ${a.timeframe} ${signalWord(a.bias)} read (${a.confidence}% at ${fmtPrice(a.price, a.symbol)}).`, true);
  }
  if (/\bcopy\b.*\b(plan|setup|trade|levels)\b/.test(q)) {
    actions.push({ type: "COPY_PLAN", text: buildPlanCopyText(a) });
    actionLabels.push("Copied plan");
    cite("Chart");
    return done(`Copied ${label} ${a.timeframe} plan to clipboard.`, true);
  }

  // High-impact write actions: strictly checked by Risk Guard + require explicit confirmation with exact parameters!
  if (intent.isHighImpactWrite) {
    const isMarket = /\b(open|take|enter|execute|place)\b.*\bpaper\s+(?:trade|long|short|buy|sell|position)\b/.test(q);
    const reqRisk = intent.requestedRiskPct ?? riskPct;
    const dir = a.lean === "LONG" ? 1 : -1;
    const entry = isMarket ? a.price : a.plan.entry;
    const stop = isMarket ? entry - dir * a.plan.riskDist : a.plan.stop;
    const target = isMarket ? entry + dir * a.plan.riskDist * a.plan.rr2 : a.plan.tp2;
    const audit = computePositionAudit(a.symbol, entry, stop, account, reqRisk, ctx.usdjpyPrice);
    cite("Chart", "Risk Guard", "Journal");

    // Hard Risk Guard enforcement — NEVER bypass vetoes or paper_only
    const guard = ctx.tradeGuard ?? ctx.riskState;
    if (isMarket && guard?.decision === "veto") {
      return done(
        `Vetoed by Risk Guard — paper ${a.lean === "LONG" ? "BUY" : "SELL"} on ${label} blocked: ${guard.reasons.join("; ")}. Resolve the breach before adding exposure.`,
        true,
      );
    }

    const trade: TradePayload = {
      symbol: a.symbol,
      side: a.lean,
      timeframe: a.timeframe,
      entry,
      stop,
      target,
      quantity: audit.qty,
      riskAmount: audit.riskUsd,
      mode: isMarket ? "MARKET" : "LIMIT",
      confidence: a.confidence,
      grade: a.grade,
      thesis: `${a.playbook.name}. ${a.thesis}`,
    };
    const actionLabel = isMarket
      ? `Paper ${a.lean === "LONG" ? "BUY" : "SELL"} · ${fmtPrice(entry, a.symbol)}`
      : `Saved ${a.lean === "LONG" ? "BUY" : "SELL"} Plan · ${fmtPrice(entry, a.symbol)}`;

    pendingConfirmation = {
      id: `confirm-${Date.now()}`,
      title: isMarket ? `Confirm Paper ${a.lean === "LONG" ? "BUY" : "SELL"} (Market)` : `Confirm Paper ${a.lean === "LONG" ? "BUY" : "SELL"} Limit Plan`,
      summary: `${label} ${a.timeframe} · Paper only · Risk Guard ${guard?.decision ?? "clear"}`,
      params: [
        { label: "Entry", value: fmtPrice(entry, a.symbol) },
        { label: "Stop", value: fmtPrice(stop, a.symbol) },
        { label: "TP2", value: `${fmtPrice(target, a.symbol)} (${a.plan.rr2.toFixed(1)}R)` },
        { label: "Size", value: `${fmtQty(audit.qty)} ${instrument(a.symbol).short}` },
        { label: "Risk", value: `${fmtUsd(audit.riskUsd)} (${reqRisk}%)` },
        { label: "Cost", value: `${fmtUsd(audit.estCostUsd)} (${(audit.costR * 100).toFixed(0)}% of 1R)` },
      ],
      action: { type: "SAVE_TRADE", trade },
      actionLabel,
      citations: ["Chart", "Risk Guard", "Journal"],
    };

    const caution = a.bias === "NO TRADE" ? " Caution: active signal is NO TRADE." : "";
    const guardNote = guard?.decision === "downgrade" ? ` Risk Guard caution: ${guard.reasons[0]}.` : "";
    return done(
      `Ready to ${isMarket ? "open paper" : "save paper limit"} ${a.lean === "LONG" ? "BUY" : "SELL"} on ${label} ${a.timeframe}: entry ${fmtPrice(entry, a.symbol)}, stop ${fmtPrice(stop, a.symbol)}, TP2 ${fmtPrice(target, a.symbol)}, size ${fmtQty(audit.qty)} ${instrument(a.symbol).short}, risking ${fmtUsd(audit.riskUsd)} (${reqRisk}%). Paper only.${caution}${guardNote} Say confirm or tap Confirm below.`,
      true,
    );
  }

  // 7. Multi-symbol comparison (e.g., "Compare BTC and Volatility 75", "EUR/USD vs GBP/USD")
  if (intent.needsCompare && ctx.comparisons && ctx.comparisons.length >= 2) {
    cite("Chart", "MTF");
    const ranked = [...ctx.comparisons].sort((x, y) => {
      const gx = GRADE_RANK[x.analysis.grade] ?? 0;
      const gy = GRADE_RANK[y.analysis.grade] ?? 0;
      if (gy !== gx) return gy - gx;
      if (y.analysis.confidence !== x.analysis.confidence) return y.analysis.confidence - x.analysis.confidence;
      return y.analysis.plan.rr2 - x.analysis.plan.rr2;
    });
    const best = ranked[0];
    const parts = ranked.map((c) => {
      const sig = signalWord(c.analysis.bias);
      return `${c.label} (${feedBadgeLabel(c.source)}): ${sig}${c.analysis.grade !== "—" ? ` ${c.analysis.grade}` : ""}, ${c.analysis.confidence}% agreement, ${c.analysis.passed}/7 checks, ${c.analysis.plan.rr2.toFixed(1)}R, ${c.htfAgree}/${c.htfTotal} HTF`;
    });
    const winner =
      best.analysis.bias === "NO TRADE"
        ? `Neither clears the trade threshold on ${a.timeframe}; ${best.label} is closest at ${best.analysis.confidence}%.`
        : `${best.label} leads with ${signalWord(best.analysis.bias)} grade ${best.analysis.grade} (${best.analysis.confidence}%, ${best.analysis.plan.rr2.toFixed(1)}R, entry ${fmtPrice(best.analysis.plan.entry, best.symbol)}, stop ${fmtPrice(best.analysis.plan.stop, best.symbol)}).`;
    return done(`${winner} Breakdown: ${parts.join(". ")}.`);
  }

  // 8. Post-mortem learning: mistakes, evolution, cooldowns
  if (intent.needsLearning && ctx.agentOps) {
    cite("Agent Ops");
    if (/\b(evolve[d]?|evolution|improved?|changed|rule|rules|learning ledger|weight ledger|cooldown)\b/.test(q) && !/\bmistake|lesson/.test(q)) {
      return done(explainEvolution(ctx.agentOps, intent.lower), true);
    }
    return done(explainLessons(ctx.agentOps, intent.lower), true);
  }

  // 9. Agent Ops & Strategy Proposal Gate Analysis (supports multi-step chaining with Risk Guard!)
  if (intent.needsAgentOps && ctx.agentOps) {
    const ops = ctx.agentOps;
    cite("Agent Ops");
    if (ops.risk) cite("Risk Guard");
    const wantsProposalExplain =
      intent.requestedProposalId !== null ||
      /\b(why|explain|failed|rejected|passed|approved|gate|latest proposal|proposal)\b/.test(q);

    if (wantsProposalExplain && ops.proposals.length > 0 && !/\b(how are the agents|agent status|agents doing)\b/.test(q)) {
      const target =
        (intent.requestedProposalId !== null ? ops.proposals.find((p) => p.id === intent.requestedProposalId) : null) ??
        (/\breject|fail/.test(q) ? ops.proposals.find((p) => p.status === "rejected") : null) ??
        (/\bapprov|pass/.test(q) ? ops.proposals.find((p) => p.status === "approved" || p.status === "active") : null) ??
        ops.proposals[0];
      if (/\b(open|show|go to)\b/.test(q)) {
        actions.push({ type: "SET_VIEW", view: "agents" });
        actionLabels.push("Opened Agent Ops");
      }
      if (target) {
        cite("Backtest");
        return done(explainProposal(target));
      }
    }

    actions.push({ type: "SET_VIEW", view: "agents" });
    actionLabels.push("Opened Agent Ops");
    const deadNote = ops.queue.dead_letter > 0 ? ` ${ops.queue.dead_letter} dead-letter job(s) require review.` : "";
    const topProp = ops.proposals.find((p) => p.status === "approved") ?? ops.proposals[0];
    const propNote = topProp ? ` Latest notable: ${explainProposal(topProp)}` : "";
    const regimeNote = ops.regime?.highVolatility?.length
      ? ` Regime alert: elevated ATR on ${ops.regime.highVolatility.slice(0, 3).map((s) => instrument(s).short).join(", ")}.`
      : "";
    return done(`${ops.briefText}${deadNote}${regimeNote}${propNote} Agent Ops opened.`);
  }

  // 9. Cross-market scan ranked by Grade → Confidence → R:R
  if (intent.needsScan && ctx.scan) {
    cite("Scanner");
    const cat = intent.mentionedCategory ?? "all";
    const scopeName = cat === "all" ? `all ${ctx.scan.length} markets` : `${categoryLabel(cat)} (${ctx.scan.length})`;
    const openScanner = /\b(open|show|go to|switch to|scan)\b/.test(q);
    if (openScanner) {
      actions.push({ type: "SET_VIEW", view: "scanner", category: cat });
      actionLabels.push(cat === "all" ? "Opened Scanner" : `Scanner · ${categoryLabel(cat, true)}`);
    }
    const rows = [...ctx.scan].sort((x, y) => {
      const gx = GRADE_RANK[x.grade] ?? 0;
      const gy = GRADE_RANK[y.grade] ?? 0;
      if (gy !== gx) return gy - gx;
      if (y.confidence !== x.confidence) return y.confidence - x.confidence;
      return y.rr2 - x.rr2;
    });
    if (!rows.length) return done(`No instruments matched ${scopeName}.`);
    if (/\b(mover|moving (?:the )?most)\b/.test(q)) {
      const top = [...rows].sort((x, y) => Math.abs(y.change) - Math.abs(x.change)).slice(0, 3);
      return done(`Top ${a.timeframe} movers across ${scopeName}: ${top.map((r) => `${r.label} ${fmtPct(r.change, 1)} (${signalWord(r.bias)})`).join(", ")}.`);
    }
    const wantLong = /\b(longs?|buys?)\b/.test(q) && !/\b(shorts?|sells?)\b/.test(q);
    const wantShort = /\b(shorts?|sells?)\b/.test(q) && !/\b(longs?|buys?)\b/.test(q);
    const tradeable = rows.filter((r) => r.bias !== "NO TRADE" && (!wantLong || r.bias === "LONG") && (!wantShort || r.bias === "SHORT"));
    const longs = rows.filter((r) => r.bias === "LONG").length;
    const shorts = rows.filter((r) => r.bias === "SHORT").length;
    if (!tradeable.length) {
      const best = rows[0];
      const filterWord = wantLong ? "BUY " : wantShort ? "SELL " : "";
      return done(`Stand down — zero ${filterWord}setups qualify across ${scopeName} on ${a.timeframe} (${longs} BUY, ${shorts} SELL, ${rows.length - longs - shorts} NO TRADE). Closest is ${best.label} at ${best.confidence}% agreement.`);
    }
    const top = tradeable[0];
    const runner = tradeable[1];
    const runnerTxt = runner ? ` Runner-up: ${runner.label} ${signalWord(runner.bias)} ${runner.grade} (${runner.confidence}%, ${runner.rr2.toFixed(1)}R).` : "";
    return done(
      `${tradeable.length}/${rows.length} setups active on ${a.timeframe} across ${scopeName} (${longs} BUY, ${shorts} SELL). Top rank: ${top.label} — ${signalWord(top.bias)} grade ${top.grade}, ${top.confidence}% agreement, ${top.rr2.toFixed(1)}R, entry ${fmtPrice(top.entry, top.symbol)}, stop ${fmtPrice(top.stop, top.symbol)}, TP2 ${fmtPrice(top.tp2, top.symbol)}.${runnerTxt}`,
    );
  }

  // 10. Backtest check / Lab navigation
  if (intent.needsBacktest && ctx.backtest) {
    cite("Backtest", "Chart");
    const bt = ctx.backtest;
    if (/\b(open|go to|show|switch to|lab|run)\b/.test(q)) {
      actions.push({ type: "SET_VIEW", view: "lab" });
      actionLabels.push("Opened Backtest Lab");
    }
    if (bt.count === 0) {
      return done(`${bt.name} triggered zero trades across 1,000 ${a.timeframe} candles of ${label}.`);
    }
    return done(
      `${bt.name} on 1,000 ${a.timeframe} candles of ${label}: ${bt.count} trades, ${bt.winRate.toFixed(0)}% win rate, ${signed(bt.netR, 1)}R net (${signed(bt.grossR, 1)}R gross), expectancy ${signed(bt.expectancy)}R, PF ${bt.profitFactor.toFixed(2)}, max DD ${bt.maxDd.toFixed(1)}%, cost drag ${bt.avgCostR.toFixed(2)}R/trade.`,
    );
  }

  // 11. Journal & alerts status
  if (intent.needsJournal && ctx.journal) {
    cite("Journal");
    const j = ctx.journal;
    if (/\b(open|go to|show|switch to)\b.*\bjournal\b/.test(q)) {
      actions.push({ type: "SET_VIEW", view: "journal" });
      actionLabels.push("Opened Journal");
    }
    if (/\balerts?\b/.test(q)) {
      if (!j.activeAlerts.length) return done("Zero active price alerts armed. Say alert me at entry to set one.");
      const list = j.activeAlerts.slice(0, 4).map((x) => `${instrument(x.symbol).label} ${x.condition === "ABOVE" ? "above" : "below"} ${fmtPrice(x.price, x.symbol)}`).join(", ");
      return done(`${j.activeAlerts.length} active alert${j.activeAlerts.length === 1 ? "" : "s"}: ${list}.`);
    }
    const openTxt = j.open.length
      ? `${j.open.length} open paper position${j.open.length === 1 ? "" : "s"} (${j.open.slice(0, 3).map((t) => `${instrument(t.symbol).short} ${t.side === "LONG" ? "BUY" : "SELL"}${t.rNow !== null ? ` ${signed(t.rNow)}R` : ""}`).join(", ")})`
      : "zero open paper positions";
    const closedTxt = j.closedCount
      ? `Closed: ${j.closedCount} trades, ${Math.round((j.wins / j.closedCount) * 100)}% win rate, ${signed(j.netR, 1)}R net (${fmtUsd(j.netPnl)}).`
      : "No closed trades yet.";
    return done(`Journal: ${openTxt}, ${j.plannedCount} planned. ${closedTxt}`);
  }

  // 12. Pure Risk Guard status audit
  if (/\b(risk guard|stand[\s-]*down|veto)\b/.test(q) && ctx.riskState && !intent.wantsSwitch && !/\bsize|sizing\b/.test(q)) {
    cite("Risk Guard");
    const r = ctx.riskState;
    if (r.standDown) {
      return done(`Risk Guard STAND-DOWN active: ${r.reasons.join("; ")}. Open ${r.metrics.openPositions}/${r.metrics.maxOpenPositions}, day P&L ${fmtUsd(r.metrics.dailyPnlUsd)}.`);
    }
    return done(
      `Risk Guard ${r.decision.toUpperCase()}: ${r.reasons.length ? r.reasons.join("; ") : "all hard limits clear"}. Open ${r.metrics.openPositions}/${r.metrics.maxOpenPositions}, exposure ${fmtUsd(r.metrics.portfolioRiskUsd)}, day P&L ${fmtUsd(r.metrics.dailyPnlUsd)}.`,
    );
  }

  // 13. Pure view navigation
  if (/\b(open|go to|show|switch to|back to|take me to)\b.*\b(desk|chart|home|terminal)\b/.test(q) && !intent.mentionedSymbol && !intent.mentionedTf) {
    actions.push({ type: "SET_VIEW", view: "desk" });
    actionLabels.push("Opened Desk");
    cite("Chart", "MTF");
    return done(`Desk active. ${buildBriefing(a, mtf, "concise", feed)}`, true);
  }
  if (/\b(open|go to|show|switch to)\b.*\b(journal|history)\b/.test(q)) {
    actions.push({ type: "SET_VIEW", view: "journal" });
    actionLabels.push("Opened Journal");
    cite("Journal");
    return done("Journal opened.", true);
  }

  // 14. Market / timeframe switch (chained with live read + MTF + Risk Guard status if stand-down)
  if (intent.wantsSwitch) {
    cite("Chart");
    if (mtf.length) cite("MTF");
    const nextSym = intent.mentionedSymbol ?? ctx.activeSymbol;
    const nextTf = intent.mentionedTf ?? ctx.activeTf;
    if (nextSym !== ctx.activeSymbol || nextTf !== ctx.activeTf) {
      actions.push({ type: "SET_MARKET", symbol: nextSym, timeframe: nextTf, openDesk: true });
      actionLabels.push(`Switched → ${instrument(nextSym).label} ${TIMEFRAMES.find((t) => t.id === nextTf)?.label ?? nextTf}`);
    } else {
      actions.push({ type: "SET_VIEW", view: "desk" });
    }
    const asksSpecific = /\b(entry|stop|target|rsi|vwap|flow|delta|volume|level|support|resistance|size|risk|chase|checklist|warning)\b/.test(q);
    if (asksSpecific) {
      if (intent.needsRiskAudit) cite("Risk Guard");
      return done(`${label} ${a.timeframe}: ${answerQuestion(intent.clean, a, mtf, account, riskPct, style, feed, ctx.riskState, ctx.usdjpyPrice)}`);
    }
    const changed = nextSym !== ctx.activeSymbol || nextTf !== ctx.activeTf;
    const guardNote = ctx.riskState?.standDown ? ` Note: Risk Guard stand-down active.` : "";
    if (ctx.riskState?.standDown) cite("Risk Guard");
    return done(`${changed ? "Switched. " : ""}${buildBriefing(a, mtf, style, feed)}${guardNote}`);
  }

  // 15. Explicit briefing (multi-step: Chart + MTF + Risk Guard if caution/veto)
  if (intent.isBrief) {
    cite("Chart");
    if (mtf.length) cite("MTF");
    let guardSuffix = "";
    if (ctx.riskState && ctx.riskState.decision !== "allow") {
      cite("Risk Guard");
      guardSuffix = ` Risk Guard ${ctx.riskState.standDown ? "STAND-DOWN" : ctx.riskState.decision.toUpperCase()}: ${ctx.riskState.reasons[0]}.`;
    }
    return done(`${buildBriefing(a, mtf, style, feed)}${guardSuffix}`);
  }

  // 16. General chart / sizing Q&A
  cite("Chart");
  if (mtf.length) cite("MTF");
  if (intent.needsRiskAudit) cite("Risk Guard");
  return done(answerQuestion(intent.clean, a, mtf, account, riskPct, style, feed, ctx.riskState, ctx.usdjpyPrice));
}

export const VOICE_COMMANDS_GUIDE = [
  { group: "Brief & Compare", items: ["“Brief me”", "“Compare BTC and Volatility 75”", "“Best setup right now”", "“Do higher timeframes agree?”", "“What does order flow say?”"] },
  { group: "Navigate", items: ["“Switch to Volatility 75”", "“Show Boom 1000”", "“Open EUR/USD 5m”", "“Scan Deriv markets”", "“Agent status”"] },
  { group: "Risk & Ops", items: ["“Size at 0.5% risk”", "“Check Risk Guard”", "“Why did the latest proposal fail?”", "“Alert me at entry”", "“Save this plan”", "“Toggle BUY/SELL signals”"] },
  { group: "Voice", items: ["“Stop” / “Quiet”", "“Repeat that”", "“Confirm” / “Cancel”", "“Mute” / “Unmute”"] },
] as const;
