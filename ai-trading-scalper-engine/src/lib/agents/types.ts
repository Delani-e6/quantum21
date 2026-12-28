// TALON multi-agent research architecture — shared domain types & defaults.

export type AgentRole = "research" | "backtest" | "market_regime" | "risk_guard" | "coordinator" | "learning";
export type JobStatus = "queued" | "running" | "completed" | "failed" | "dead_letter";
export type ProposalStatus = "proposed" | "backtesting" | "approved" | "rejected" | "active" | "retired";
export type StrategyKind = "ema_cross" | "vwap_reclaim" | "rsi_fade" | "momentum_breakout";

export type JobType =
  | "research.scan"
  | "backtest.run"
  | "market_regime.scan"
  | "risk_guard.evaluate"
  | "coordinator.summarize"
  | "learning.reflect";

export const JOB_ROLES: Record<JobType, AgentRole> = {
  "research.scan": "research",
  "backtest.run": "backtest",
  "market_regime.scan": "market_regime",
  "risk_guard.evaluate": "risk_guard",
  "coordinator.summarize": "coordinator",
  "learning.reflect": "learning",
};

export type StrategyRules = {
  strategy: StrategyKind;
  direction: "both" | "long" | "short";
  /** Explicit research rationale, carried with a mutation lineage; never code-executed. */
  mutation_rationale?: string;
  params: {
    fastEma: number;
    slowEma: number;
    biasEma: number;
    rsiPeriod: number;
    rsiLongMin: number;
    rsiLongMax: number;
    rsiShortMin: number;
    rsiShortMax: number;
    atrPeriod: number;
    stopAtr: number;
    targetR: number;
    maxHoldBars: number;
    minAdx: number;
    maxAdx: number;
    minVolumeRatio: number;
    requireVwapSide: boolean;
    lookbackBars: number;
    minRsiTurn: number;
    maxStopAtr: number;
    minTargetR: number;
    maxSignalRangeAtr: number;
    avoidThinSession: boolean;
  };
  thesis?: string;
};

export type Thresholds = {
  minTrades: number;
  minProfitFactor: number;
  minExpectancyR: number;
  maxDrawdownPct: number;
  minOosExpectancyR: number;
  maxAverageCostR: number;
  minWinRatePct: number;
};

export const DEFAULT_THRESHOLDS: Thresholds = {
  minTrades: 25,
  minProfitFactor: 1.25,
  minExpectancyR: 0.08,
  maxDrawdownPct: 18,
  minOosExpectancyR: 0,
  maxAverageCostR: 0.55,
  minWinRatePct: 0,
};

/** Stricter gates used only by the optional auto-promote rule. */
export const DEFAULT_AUTO_THRESHOLDS: Thresholds = {
  minTrades: 40,
  minProfitFactor: 1.45,
  minExpectancyR: 0.14,
  maxDrawdownPct: 12,
  minOosExpectancyR: 0.06,
  maxAverageCostR: 0.4,
  minWinRatePct: 0,
};

export type RiskRules = {
  accountSize: number;
  maxRiskPerTradePct: number;
  dailyLossCapPct: number;
  maxOpenPositions: number;
  maxPortfolioRiskPct: number;
  cooldownAfterLosses: number;
  cooldownMinutes: number;
  maxAtrPctForEntry: number;
  blockOnUnverifiedSetup: boolean;
};

export const DEFAULT_RISK_RULES: RiskRules = {
  accountSize: 10000,
  maxRiskPerTradePct: 2,
  dailyLossCapPct: 4,
  maxOpenPositions: 4,
  maxPortfolioRiskPct: 3,
  cooldownAfterLosses: 2,
  cooldownMinutes: 45,
  maxAtrPctForEntry: 2.5,
  blockOnUnverifiedSetup: true,
};

export type CostAssumptions = { feesBps: number; slippageBps: number };
export const DEFAULT_COSTS: CostAssumptions = { feesBps: 2.5, slippageBps: 1.5 };

export type RiskState = {
  decision: "allow" | "veto" | "downgrade";
  standDown: boolean;
  reasons: string[];
  evaluatedAt: string;
  metrics: {
    openPositions: number;
    plannedPositions: number;
    portfolioRiskUsd: number;
    dailyPnlUsd: number;
    dailyLossCapUsd: number;
    consecutiveLosses: number;
    cooldownUntil: string | null;
    maxAtrPct: number | null;
    accountSize: number;
    maxOpenPositions: number;
    maxRiskPerTradeUsd: number;
  };
};

export type RegimeInstrument = {
  symbol: string;
  label: string;
  category?: "crypto" | "deriv" | "forex" | "indices";
  source?: string;
  price: number;
  regime: string;
  bias: string;
  atrPct: number;
  atrCapPct?: number;
  costBps?: number;
  adx: number;
  rsi: number;
  vwapDist: number;
  highVolatility: boolean;
};

export type RegimeSnapshot = {
  generatedAt: string;
  timeframe: string;
  category?: string;
  session: { name: string; quality: string };
  summary: string;
  instruments: RegimeInstrument[];
  highVolatility: string[];
  source: string;
};

export type CoordinatorSummary = {
  generatedAt: string;
  headline: string;
  text: string;
  speech: string;
  highSignal: string[];
  counts: {
    queued: number;
    running: number;
    completed: number;
    failed: number;
    deadLetter: number;
    proposed: number;
    backtesting: number;
    approved: number;
    rejected: number;
    active: number;
    retired: number;
    backtestRuns: number;
  };
};

export type AgentConfig = {
  paused: boolean;
  autoPromote: boolean;
  humanInLoop: boolean;
  autoTick: boolean;
  researchMinIntervalSec: number;
  thresholds: Thresholds;
  autoThresholds: Thresholds;
  risk: RiskRules;
  costs: CostAssumptions;
  researchCursor: number;
  lastResearchAt: string | null;
  lastTickAt: string | null;
  riskState: RiskState | null;
  summary: CoordinatorSummary | null;
  regime: RegimeSnapshot | null;
};

export const AGENT_CONFIG_DEFAULTS: AgentConfig = {
  paused: false,
  autoPromote: false,
  humanInLoop: true,
  autoTick: true,
  researchMinIntervalSec: 30,
  thresholds: DEFAULT_THRESHOLDS,
  autoThresholds: DEFAULT_AUTO_THRESHOLDS,
  risk: DEFAULT_RISK_RULES,
  costs: DEFAULT_COSTS,
  researchCursor: 0,
  lastResearchAt: null,
  lastTickAt: null,
  riskState: null,
  summary: null,
  regime: null,
};

export const BASE_RULE_PARAMS: StrategyRules["params"] = {
  fastEma: 9,
  slowEma: 21,
  biasEma: 50,
  rsiPeriod: 14,
  rsiLongMin: 47,
  rsiLongMax: 74,
  rsiShortMin: 26,
  rsiShortMax: 53,
  atrPeriod: 14,
  stopAtr: 1,
  targetR: 1.8,
  maxHoldBars: 36,
  minAdx: 0,
  maxAdx: 100,
  minVolumeRatio: 0,
  requireVwapSide: true,
  lookbackBars: 20,
  minRsiTurn: 33,
  maxStopAtr: 3,
  minTargetR: 0.8,
  maxSignalRangeAtr: 3.2,
  avoidThinSession: false,
};

export const PROPOSAL_STATUSES: ProposalStatus[] = ["proposed", "backtesting", "approved", "rejected", "active", "retired"];
export const JOB_STATUSES: JobStatus[] = ["queued", "running", "completed", "failed", "dead_letter"];

// ---------- API / UI facing row shapes ----------
export type BacktestMetricsView = {
  symbols?: string[];
  timeframe?: string;
  dataSource?: string;
  sampleRange?: string;
  trades?: number;
  winRatePct?: number;
  netR?: number;
  grossR?: number;
  avgCostR?: number;
  expectancyR?: number;
  profitFactor?: number;
  maxDrawdownPct?: number;
  tradeSharpe?: number;
  sortino?: number;
  maxConsecutiveLosses?: number;
  avgHoldBars?: number;
  longR?: number;
  shortR?: number;
  inSample?: { trades: number; expectancyR: number; netR: number; profitFactor: number; winRatePct: number };
  outOfSample?: { trades: number; expectancyR: number; netR: number; profitFactor: number; winRatePct: number };
  refusal?: { trades: number; winRatePct: number; netR: number; expectancyR: number };
};

export type BacktestRunView = {
  id: number;
  strategyProposalId: number;
  datasetRange: string;
  feesBps: number;
  slippageBps: number;
  metrics: BacktestMetricsView;
  passed: boolean;
  rejectionReasons: string[];
  createdAt: string;
};

export type ProposalView = {
  id: number;
  parentStrategyId: number | null;
  name: string;
  summary: string;
  assetScope: string;
  timeframe: string;
  rules: StrategyRules;
  sourceUrls: string[];
  status: ProposalStatus;
  origin: string;
  createdAt: string;
  updatedAt: string;
  backtestCount: number;
  latestBacktest: BacktestRunView | null;
};

export type AgentEventView = {
  id: number;
  agentRole: AgentRole;
  eventType: string;
  entityType: string | null;
  entityId: number | null;
  message: string;
  metadata: Record<string, unknown>;
  createdAt: string;
};

export type AgentJobView = {
  id: number;
  agentRole: AgentRole;
  jobType: string;
  status: JobStatus;
  attempts: number;
  maxAttempts: number;
  runAfter: string;
  lockedBy: string | null;
  lockedAt: string | null;
  errorMessage: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type WorkerInfo = {
  background: boolean;
  paused: boolean;
  autoTick: boolean;
  tickIntervalMs: number;
  lastTickAt: string | null;
  staleAfterSec: number;
};

// ---------- Closed-loop learning types ----------
export type LessonCategory = "crypto" | "deriv" | "forex" | "indices_metals";
export type LessonSourceType = "trade_loss" | "backtest_reject" | "risk_veto" | "oos_decay" | "dead_letter";
export type LessonFailureCode = "spread_drag" | "spike_stopout" | "regime_mismatch" | "proxy_flow_divergence" | "overfit_fragility" | "thin_session" | "other";
export type LessonStatus = "active" | "superseded" | "verified";

export type AgentLessonView = {
  id: number;
  category: LessonCategory;
  symbol: string;
  timeframe: string;
  regimeTag: string;
  feedSource: "BINANCE" | "DERIV" | "YAHOO" | "SIM";
  sourceType: LessonSourceType;
  failureCode: LessonFailureCode;
  rootCause: string;
  ruleAdjustment: string;
  confidence: number;
  sampleCount: number;
  status: LessonStatus;
  dedupeKey: string;
  evidence: Record<string, unknown>;
  relatedEntityType: string | null;
  relatedEntityId: number | null;
  createdAt: string;
  updatedAt: string;
};

export type WeightLedgerView = {
  id: number;
  category: LessonCategory;
  symbol: string;
  regimeTag: string;
  component: string;
  adjustmentPct: number;
  sampleCount: number;
  applied: boolean;
  status: "proposed" | "applied" | "decayed" | "reverted";
  lastOosDelta: number | null;
  reason: string;
  sourceLessonId: number | null;
  createdAt: string;
  updatedAt: string;
};

export type LearningCooldownView = {
  id: number;
  cooldownKey: string;
  category: LessonCategory;
  symbol: string;
  reason: string;
  sourceType: string;
  sourceLessonId: number | null;
  status: "active" | "expired" | "cleared";
  startsAt: string;
  expiresAt: string;
  createdAt: string;
};

export type LessonCounts = {
  total: number;
  active: number;
  verified: number;
  superseded: number;
  byFailureCode: Record<string, number>;
  byCategory: Record<string, number>;
  cooldownsActive: number;
  appliedAdjustments: number;
  proposedAdjustments: number;
  decayedAdjustments: number;
};

export type AgentStatus = {
  config: AgentConfig;
  queue: Record<JobStatus, number> & {
    proposed: number;
    backtesting: number;
    approved: number;
    rejected: number;
    active: number;
    retired: number;
    oldestQueuedAgeSec: number | null;
    staleRunning: number;
  };
  worker: WorkerInfo;
  proposals: ProposalView[];
  activeStrategies: ProposalView[];
  recentRuns: BacktestRunView[];
  lessons: AgentLessonView[];
  weightLedger: WeightLedgerView[];
  learningCooldowns: LearningCooldownView[];
  lessonCounts: LessonCounts;
  events: AgentEventView[];
  jobs: AgentJobView[];
  risk: RiskState | null;
  summary: CoordinatorSummary | null;
  regime: RegimeSnapshot | null;
  capabilities: {
    searchProvider: "tavily" | "brave" | "none";
    searchConfigured: boolean;
    dataMode: "live" | "live-with-synthetic-fallback";
    env: { tavily: boolean; brave: boolean; openai: boolean; gemini: boolean };
  };
  generatedAt: string;
};
