import { pgTable, serial, text, doublePrecision, integer, boolean, timestamp, jsonb } from "drizzle-orm/pg-core";

export const trades = pgTable("trades", {
  id: serial("id").primaryKey(),
  symbol: text("symbol").notNull(),
  side: text("side").notNull().default("LONG"),
  timeframe: text("timeframe").notNull().default("5m"),
  entry: doublePrecision("entry").notNull(),
  stop: doublePrecision("stop").notNull(),
  target: doublePrecision("target").notNull(),
  quantity: doublePrecision("quantity").notNull().default(0),
  riskAmount: doublePrecision("risk_amount").notNull().default(0),
  status: text("status").notNull().default("OPEN"),
  exitPrice: doublePrecision("exit_price"),
  pnl: doublePrecision("pnl"),
  rMultiple: doublePrecision("r_multiple"),
  confidence: integer("confidence").notNull().default(0),
  grade: text("grade").notNull().default("—"),
  thesis: text("thesis").notNull().default(""),
  notes: text("notes").notNull().default(""),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  closedAt: timestamp("closed_at"),
});

export const alerts = pgTable("alerts", {
  id: serial("id").primaryKey(),
  symbol: text("symbol").notNull(),
  condition: text("condition").notNull().default("ABOVE"),
  price: doublePrecision("price").notNull(),
  note: text("note").notNull().default(""),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const analyses = pgTable("analyses", {
  id: serial("id").primaryKey(),
  symbol: text("symbol").notNull(),
  timeframe: text("timeframe").notNull(),
  bias: text("bias").notNull(),
  confidence: integer("confidence").notNull(),
  grade: text("grade").notNull(),
  price: doublePrecision("price").notNull(),
  summary: text("summary").notNull().default(""),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const voiceMessages = pgTable("voice_messages", {
  id: serial("id").primaryKey(),
  role: text("role").notNull(),
  text: text("text").notNull(),
  speech: text("speech").notNull().default(""),
  source: text("source").notNull().default("voice"),
  symbol: text("symbol").notNull().default("BTCUSDT"),
  timeframe: text("timeframe").notNull().default("5m"),
  actionsJson: text("actions_json").notNull().default("[]"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ---------- Multi-agent research & strategy architecture ----------
// Queue + strategy state machine + audit trail. DDL is mirrored by
// `ensureAgentSchema()` in src/lib/agents/db.ts (idempotent CREATE IF NOT EXISTS).

export const agentJobs = pgTable("agent_jobs", {
  id: serial("id").primaryKey(),
  agentRole: text("agent_role").notNull(),
  jobType: text("job_type").notNull(),
  payloadJson: jsonb("payload_json").$type<Record<string, unknown>>().notNull().default({}),
  status: text("status").notNull().default("queued"),
  attempts: integer("attempts").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(3),
  runAfter: timestamp("run_after", { withTimezone: true }).notNull().defaultNow(),
  lockedBy: text("locked_by"),
  lockedAt: timestamp("locked_at", { withTimezone: true }),
  errorMessage: text("error_message"),
  dedupeKey: text("dedupe_key"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const strategyProposals = pgTable("strategy_proposals", {
  id: serial("id").primaryKey(),
  parentStrategyId: integer("parent_strategy_id"),
  name: text("name").notNull(),
  summary: text("summary").notNull().default(""),
  assetScope: text("asset_scope").notNull().default("BTCUSDT"),
  timeframe: text("timeframe").notNull().default("5m"),
  rulesJson: jsonb("rules_json").$type<Record<string, unknown>>().notNull().default({}),
  sourceUrlsJson: jsonb("source_urls_json").$type<string[]>().notNull().default([]),
  status: text("status").notNull().default("proposed"),
  fingerprint: text("fingerprint").notNull().default(""),
  origin: text("origin").notNull().default("research"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const backtestRuns = pgTable("backtest_runs", {
  id: serial("id").primaryKey(),
  strategyProposalId: integer("strategy_proposal_id").notNull(),
  datasetRange: text("dataset_range").notNull().default(""),
  feesBps: doublePrecision("fees_bps").notNull().default(0),
  slippageBps: doublePrecision("slippage_bps").notNull().default(0),
  metricsJson: jsonb("metrics_json").$type<Record<string, unknown>>().notNull().default({}),
  passed: boolean("passed").notNull().default(false),
  rejectionReasonsJson: jsonb("rejection_reasons_json").$type<string[]>().notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const agentEvents = pgTable("agent_events", {
  id: serial("id").primaryKey(),
  agentRole: text("agent_role").notNull(),
  eventType: text("event_type").notNull(),
  entityType: text("entity_type"),
  entityId: integer("entity_id"),
  message: text("message").notNull().default(""),
  metadataJson: jsonb("metadata_json").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const agentConfig = pgTable("agent_config", {
  id: integer("id").primaryKey().default(1),
  paused: boolean("paused").notNull().default(false),
  autoPromote: boolean("auto_promote").notNull().default(false),
  humanInLoop: boolean("human_in_loop").notNull().default(true),
  autoTick: boolean("auto_tick").notNull().default(true),
  researchMinIntervalSec: integer("research_min_interval_sec").notNull().default(30),
  thresholdsJson: jsonb("thresholds_json").$type<Record<string, unknown>>().notNull().default({}),
  autoThresholdsJson: jsonb("auto_thresholds_json").$type<Record<string, unknown>>().notNull().default({}),
  riskJson: jsonb("risk_json").$type<Record<string, unknown>>().notNull().default({}),
  costsJson: jsonb("costs_json").$type<Record<string, unknown>>().notNull().default({}),
  researchCursor: integer("research_cursor").notNull().default(0),
  lastResearchAt: timestamp("last_research_at", { withTimezone: true }),
  lastTickAt: timestamp("last_tick_at", { withTimezone: true }),
  riskStateJson: jsonb("risk_state_json").$type<Record<string, unknown>>().notNull().default({}),
  summaryJson: jsonb("summary_json").$type<Record<string, unknown>>().notNull().default({}),
  regimeJson: jsonb("regime_json").$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const agentLessons = pgTable("agent_lessons", {
  id: serial("id").primaryKey(),
  category: text("category").notNull(),
  symbol: text("symbol").notNull(),
  timeframe: text("timeframe").notNull().default("5m"),
  regimeTag: text("regime_tag").notNull().default("unknown"),
  feedSource: text("feed_source").notNull().default("SIM"),
  sourceType: text("source_type").notNull(),
  failureCode: text("failure_code").notNull().default("other"),
  rootCause: text("root_cause").notNull().default(""),
  ruleAdjustment: text("rule_adjustment").notNull().default(""),
  confidence: doublePrecision("confidence").notNull().default(0),
  sampleCount: integer("sample_count").notNull().default(1),
  status: text("status").notNull().default("active"),
  dedupeKey: text("dedupe_key").notNull().unique(),
  evidenceJson: jsonb("evidence_json").$type<Record<string, unknown>>().notNull().default({}),
  relatedEntityType: text("related_entity_type"),
  relatedEntityId: integer("related_entity_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const agentWeightLedger = pgTable("agent_weight_ledger", {
  id: serial("id").primaryKey(),
  category: text("category").notNull(),
  symbol: text("symbol").notNull().default("*"),
  regimeTag: text("regime_tag").notNull().default("any"),
  component: text("component").notNull(),
  adjustmentPct: doublePrecision("adjustment_pct").notNull().default(0),
  sampleCount: integer("sample_count").notNull().default(0),
  applied: boolean("applied").notNull().default(false),
  status: text("status").notNull().default("proposed"),
  lastOosDelta: doublePrecision("last_oos_delta"),
  reason: text("reason").notNull().default(""),
  sourceLessonId: integer("source_lesson_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const agentLearningCooldowns = pgTable("agent_learning_cooldowns", {
  id: serial("id").primaryKey(),
  cooldownKey: text("cooldown_key").notNull().unique(),
  category: text("category").notNull(),
  symbol: text("symbol").notNull().default("*"),
  reason: text("reason").notNull(),
  sourceType: text("source_type").notNull(),
  sourceLessonId: integer("source_lesson_id"),
  status: text("status").notNull().default("active"),
  startsAt: timestamp("starts_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
