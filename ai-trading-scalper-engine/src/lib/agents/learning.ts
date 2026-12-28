// Closed-loop learning reflection. Deterministic and auditable: it creates lessons,
// bounded advisories and optional cooldown suggestions, but never edits Risk Guard
// limits, approval thresholds, source code, or paper-only execution boundaries.

import { createHash } from "node:crypto";
import { pool } from "@/db";
import { INSTRUMENTS, clamp, instrument, sessionInfo } from "@/lib/engine";
import { getMarket } from "@/lib/market";
import { AgentJobRow, enqueueJob, ensureAgentSchema, logEvent } from "./db";
import {
  AgentConfig,
  AgentLessonView,
  JobType,
  LearningCooldownView,
  LessonCategory,
  LessonCounts,
  LessonFailureCode,
  LessonSourceType,
  LessonStatus,
  WeightLedgerView,
} from "./types";

export const LEARNING_MIN_APPLY_SAMPLES = 5;
export const LEARNING_MAX_ADJUSTMENT_PCT = 15;
export const LEARNING_DEFAULT_COOLDOWN_MINUTES = 30;

export type LearningTrigger = {
  sourceType: LessonSourceType;
  entityType: string;
  entityId?: number | null;
  symbol?: string;
  timeframe?: string;
  feedSource?: string;
  regimeTag?: string;
  rootCause?: string;
  failureCode?: LessonFailureCode;
  ruleAdjustment?: string;
  confidence?: number;
  evidence?: Record<string, unknown>;
};

function categoryOf(symbol?: string): LessonCategory {
  if (!symbol) return "crypto";
  const cat = instrument(symbol).category;
  if (cat === "indices") return "indices_metals";
  return cat;
}

function feedSourceOf(symbol: string | undefined, supplied?: string): "BINANCE" | "DERIV" | "YAHOO" | "SIM" {
  if (supplied === "BINANCE" || supplied === "DERIV" || supplied === "YAHOO" || supplied === "SIM") return supplied;
  if (!symbol) return "SIM";
  const inst = instrument(symbol);
  if (inst.provider === "binance") return "BINANCE";
  if (inst.provider === "deriv") return "DERIV";
  if (inst.provider === "yahoo") return "YAHOO";
  return "SIM";
}

function sha(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 24);
}

function compactKeyPart(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 48) || "unknown";
}

/**
 * Queue one reflection job per root event. Database dedupe_key + the existing
 * atomic FOR UPDATE SKIP LOCKED claim prevent repeated workers from duplicating it.
 */
export async function enqueueLearningReflect(trigger: LearningTrigger): Promise<{ jobId: number; deduped: boolean } | null> {
  try {
    await ensureAgentSchema();
    const symbol = trigger.symbol ? instrument(trigger.symbol).symbol : "*";
    const entityId = trigger.entityId ?? null;
    const fallbackWindow = Math.floor(Date.now() / (30 * 60 * 1000));
    const dedupeKey = [
      "learn",
      trigger.sourceType,
      compactKeyPart(trigger.entityType),
      entityId === null ? `${symbol}_${fallbackWindow}` : String(entityId),
    ].join(":");
    const payload: Record<string, unknown> = {
      ...trigger,
      symbol,
      dedupeKey,
      feedSource: feedSourceOf(symbol === "*" ? undefined : symbol, trigger.feedSource),
    };
    const wasQueued = await pool.query(
      `SELECT id FROM agent_jobs WHERE dedupe_key = $1 AND status IN ('queued','running') LIMIT 1`,
      [dedupeKey],
    );
    const job = await enqueueJob({
      type: "learning.reflect" as JobType,
      role: "learning",
      payload,
      maxAttempts: 3,
      dedupeKey,
    });
    return { jobId: job.id, deduped: wasQueued.rows.length > 0 };
  } catch (err) {
    console.warn("[learning] could not enqueue reflection:", err instanceof Error ? err.message : err);
    return null;
  }
}

function stringValue(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}
function numericValue(v: unknown): number | null {
  const n = Number(v);
  return isFinite(n) ? n : null;
}

function classifyFailure(trigger: LearningTrigger, evidence: Record<string, unknown>): LessonFailureCode {
  if (trigger.failureCode) return trigger.failureCode;
  const reasons = Array.isArray(evidence.rejectionReasons) ? evidence.rejectionReasons.map(String).join(" ").toLowerCase() : "";
  const message = `${stringValue(trigger.rootCause)} ${stringValue(evidence.message)} ${reasons}`.toLowerCase();
  if (/proxy.flow|clv|proxy delta|divergen/.test(message)) return "proxy_flow_divergence";
  if (/spread|cost drag|cost-to-stop|friction/.test(message)) return "spread_drag";
  if (/spike|stop.?out|overshoot|wick/.test(message)) return "spike_stopout";
  if (/regime|chop|trend mismatch|counter.?trend|session mismatch/.test(message)) return "regime_mismatch";
  if (/out.of.sample|oos|curve.fit|decay|fragil/.test(message)) return "overfit_fragility";
  if (/thin session|quiet session|low liquidity|rollover/.test(message)) return "thin_session";
  return "other";
}

function ruleAdvice(code: LessonFailureCode, symbol: string, sourceType: LessonSourceType): string {
  const inst = instrument(symbol);
  if (code === "spread_drag") {
    return `Re-test ${inst.label} with a wider ATR stop buffer and a stricter minimum target; require estimated spread cost below 25% of one R. Do not lower fees or promotion gates.`;
  }
  if (code === "spike_stopout") {
    return inst.simProfile === "boom" || inst.simProfile === "crash"
      ? `Re-test ${inst.label} with a ${inst.simProfile} spike-range filter and a wider ATR buffer; reject entry candles above the configured range/ATR cap.`
      : `Re-test ${inst.label} with a maximum signal-candle range/ATR filter and a modestly wider stop. Keep the original size and Risk Guard limits.`;
  }
  if (code === "regime_mismatch") return `Re-test ${inst.label} with a stricter ADX/VWAP alignment filter for the ${sourceType} context; compare against the original out-of-sample window.`;
  if (code === "proxy_flow_divergence") return `Treat CLV × tick-volume flow as a proxy only on ${inst.label}; require price/VWAP confirmation and reduce the proxy-flow contribution in the next hypothesis. Never fabricate L2.`;
  if (code === "overfit_fragility") return `Simplify ${inst.label} parameters and re-run untouched out-of-sample data. Do not promote based on in-sample performance; keep all existing minimum sample and OOS gates.`;
  if (code === "thin_session") return `Add a testable session/time filter for ${inst.label}; compare normal-session results against rollover and thin-session periods before any new proposal.`;
  return `Review ${inst.label} event evidence, formulate one bounded parameter/filter mutation, preserve parent-strategy lineage, and require a fresh out-of-sample backtest.`;
}

function componentFor(code: LessonFailureCode): string {
  if (code === "spread_drag") return "cost_to_stop_filter";
  if (code === "spike_stopout") return "spike_range_filter";
  if (code === "regime_mismatch") return "regime_alignment_filter";
  if (code === "proxy_flow_divergence") return "proxy_flow_weight";
  if (code === "overfit_fragility" || code === "oos_decay" as LessonFailureCode) return "oos_robustness_filter";
  if (code === "thin_session") return "session_liquidity_filter";
  return "setup_confidence_filter";
}

function inferRegime(config: AgentConfig, symbol: string, explicit?: string): string {
  if (explicit) return compactKeyPart(explicit);
  const i = config.regime?.instruments?.find((x) => x.symbol === symbol);
  if (i?.regime) return compactKeyPart(i.regime);
  return compactKeyPart(sessionInfo(new Date(), symbol).name);
}

async function buildContext(trigger: LearningTrigger, config: AgentConfig) {
  const evidence = { ...(trigger.evidence ?? {}) };
  const symbol = trigger.symbol && INSTRUMENTS.some((i) => i.symbol === trigger.symbol) ? trigger.symbol : "BTCUSDT";
  const timeframe = trigger.timeframe && ["1m", "3m", "5m", "15m", "1h", "4h"].includes(trigger.timeframe) ? trigger.timeframe : "5m";
  let feedSource = feedSourceOf(symbol, trigger.feedSource);
  let regimeTag = inferRegime(config, symbol, trigger.regimeTag);
  try {
    const m = await getMarket(symbol, timeframe, 120);
    feedSource = m.source;
    evidence.feedSource = m.source;
    evidence.flowMode = m.flowMode;
    evidence.marketClosed = m.marketClosed;
    const inst = instrument(symbol);
    evidence.assetClass = inst.category;
    evidence.assetCostBps = inst.costBps;
    evidence.pipUnit = inst.pipUnit;
    evidence.pipSize = inst.pipSize;
    const last = m.candles[m.candles.length - 1];
    if (last) {
      const range = Math.max(last.h - last.l, 1e-12);
      const atrProxyPct = (range / Math.max(last.c, 1e-12)) * 100;
      evidence.currentPrice = last.c;
      evidence.latestCandleRangeAtrEstimate = atrProxyPct;
      regimeTag = inferRegime(config, symbol, trigger.regimeTag) || "unknown";
    }
  } catch {
    evidence.assetClass = instrument(symbol).category;
  }
  return { evidence, symbol, timeframe, feedSource, regimeTag };
}

async function updateWeightLedger(input: {
  category: LessonCategory;
  symbol: string;
  regimeTag: string;
  component: string;
  code: LessonFailureCode;
  reason: string;
  lessonId: number;
  oosDelta: number | null;
}) {
  const match = await pool.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM agent_lessons
     WHERE category = $1 AND symbol = $2 AND regime_tag = $3 AND failure_code = $4
       AND status = 'active' AND created_at >= now() - interval '90 days'`,
    [input.category, input.symbol, input.regimeTag, input.code],
  );
  const samples = Number(match.rows[0]?.n ?? "0");
  const old = await pool.query<{ adjustment_pct: number; sample_count: number }>(
    `SELECT adjustment_pct, sample_count FROM agent_weight_ledger
     WHERE category = $1 AND symbol = $2 AND regime_tag = $3 AND component = $4 LIMIT 1`,
    [input.category, input.symbol, input.regimeTag, input.component],
  );
  const current = old.rows[0]?.adjustment_pct ?? 0;
  const oldSamples = old.rows[0]?.sample_count ?? 0;
  let next = current;
  let status: "proposed" | "applied" | "decayed" = samples >= 5 ? "applied" : "proposed";
  let reason = input.reason;

  // Failure evidence proposes a small negative penalty, capped at ±15%.
  if (input.oosDelta !== null && input.oosDelta < 0) {
    next = current * 0.5; // decay prior adjustment toward neutral when OOS slips
    status = "decayed";
    reason = `Out-of-sample expectancy slipped ${input.oosDelta.toFixed(3)}R; prior adjustment decayed 50% toward neutral. ${input.reason}`;
  } else if (samples >= 5) {
    const penalty = input.code === "other" ? 1 : 2.5;
    next = clamp(current - penalty, -15, 15);
    reason = `${samples} corroborating lesson samples; bounded ${penalty.toFixed(1)}% penalty proposed/applied. ${input.reason}`;
  } else {
    reason = `${samples}/5 samples; advisory only, not applied. ${input.reason}`;
  }
  const applied = status === "applied";
  await pool.query(
    `INSERT INTO agent_weight_ledger
       (category, symbol, regime_tag, component, adjustment_pct, sample_count, applied, status, last_oos_delta, reason, source_lesson_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     ON CONFLICT (category, symbol, regime_tag, component)
     DO UPDATE SET adjustment_pct = EXCLUDED.adjustment_pct,
                   sample_count = EXCLUDED.sample_count,
                   applied = EXCLUDED.applied,
                   status = EXCLUDED.status,
                   last_oos_delta = EXCLUDED.last_oos_delta,
                   reason = EXCLUDED.reason,
                   source_lesson_id = EXCLUDED.source_lesson_id,
                   updated_at = now()`,
    [input.category, input.symbol, input.regimeTag, input.component, Number(next.toFixed(2)), Math.max(samples, oldSamples + 1), applied, status, input.oosDelta, reason, input.lessonId],
  );
  return { adjustmentPct: Number(next.toFixed(2)), sampleCount: Math.max(samples, oldSamples + 1), applied, status, reason };
}

async function maybeCreateCooldown(input: {
  category: LessonCategory;
  symbol: string;
  failureCode: LessonFailureCode;
  sourceType: LessonSourceType;
  lessonId: number;
  config: AgentConfig;
}): Promise<number | null> {
  if (!new Set<LessonFailureCode>(["spike_stopout", "regime_mismatch", "thin_session"]).has(input.failureCode)) return null;
  const n = await pool.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM agent_lessons
     WHERE symbol = $1 AND category = $2 AND failure_code = $3 AND created_at >= now() - interval '7 days'`,
    [input.symbol, input.category, input.failureCode],
  );
  const sampleCount = Number(n.rows[0]?.n ?? "0");
  if (sampleCount < 3) return null;
  const key = `learning:${input.failureCode}:${input.symbol}`;
  const minutes = clamp(input.config.risk.cooldownMinutes || LEARNING_DEFAULT_COOLDOWN_MINUTES, 10, 120);
  const reason = `${sampleCount} repeated ${input.failureCode.replace(/_/g, " ")} lessons on ${instrument(input.symbol).label} in 7 days. Advisory pause: retest with the recommended filter before another paper entry.`;
  const result = await pool.query<{ id: number }>(
    `INSERT INTO agent_learning_cooldowns
       (cooldown_key, category, symbol, reason, source_type, source_lesson_id, status, starts_at, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,'active',now(),now() + ($7 || ' minutes')::interval)
     ON CONFLICT (cooldown_key) DO UPDATE SET
       reason = EXCLUDED.reason, source_lesson_id = EXCLUDED.source_lesson_id,
       status = CASE WHEN agent_learning_cooldowns.expires_at < now() THEN 'active' ELSE agent_learning_cooldowns.status END,
       starts_at = CASE WHEN agent_learning_cooldowns.expires_at < now() THEN now() ELSE agent_learning_cooldowns.starts_at END,
       expires_at = CASE WHEN agent_learning_cooldowns.expires_at < now() THEN EXCLUDED.expires_at ELSE agent_learning_cooldowns.expires_at END,
       updated_at = now()
     RETURNING id`,
    [key, input.category, input.symbol, reason, input.sourceType, input.lessonId, String(minutes)],
  );
  const id = result.rows[0]?.id ?? null;
  await logEvent("learning", "learning.cooldown_proposed", reason, {
    entityType: "learning_cooldown", entityId: id, metadata: { cooldownKey: key, minutes, sampleCount, enforcement: "advisory_only_risk_guard_unchanged" },
  });
  return id;
}

export async function runLearningReflect(job: AgentJobRow, config: AgentConfig): Promise<string> {
  await ensureAgentSchema();
  const payload = (job.payload_json ?? {}) as Record<string, unknown>;
  const sourceType = String(payload.sourceType ?? "dead_letter") as LessonSourceType;
  const entityType = String(payload.entityType ?? "agent_event");
  const entityId = typeof payload.entityId === "number" ? payload.entityId : null;
  const seedEvidence = payload.evidence && typeof payload.evidence === "object" ? (payload.evidence as Record<string, unknown>) : {};
  const trigger: LearningTrigger = {
    sourceType,
    entityType,
    entityId,
    symbol: typeof payload.symbol === "string" ? payload.symbol : "BTCUSDT",
    timeframe: typeof payload.timeframe === "string" ? payload.timeframe : "5m",
    feedSource: typeof payload.feedSource === "string" ? payload.feedSource : undefined,
    regimeTag: typeof payload.regimeTag === "string" ? payload.regimeTag : undefined,
    rootCause: typeof payload.rootCause === "string" ? payload.rootCause : undefined,
    failureCode: typeof payload.failureCode === "string" ? payload.failureCode as LessonFailureCode : undefined,
    evidence: seedEvidence,
  };
  const ctx = await buildContext(trigger, config);
  const failureCode = classifyFailure(trigger, ctx.evidence);
  const rootCause = trigger.rootCause || inferRootCause(sourceType, failureCode, ctx.evidence, trigger.symbol ?? "BTCUSDT");
  const adjustment = trigger.ruleAdjustment || ruleAdvice(failureCode, ctx.symbol, sourceType);
  const dedupeKey = String(payload.dedupeKey ?? `${sourceType}:${entityType}:${entityId ?? `${ctx.symbol}:${failureCode}:${Math.floor(Date.now() / 1800000)}`}`);
  const evidence = {
    ...ctx.evidence,
    ...seedEvidence,
    sourceType,
    entityType,
    entityId,
    failureCode,
    mutationPolicy: "bounded_advisory_only",
    triggerJobId: job.id,
  };
  const baseConfidence = typeof payload.confidence === "number" ? clamp(payload.confidence, 0, 1) : confidenceFor(sourceType, failureCode);

  const inserted = await pool.query<{
    id: number; sample_count: number; confidence: number; created_at: Date; updated_at: Date;
  }>(
    `INSERT INTO agent_lessons
       (category, symbol, timeframe, regime_tag, feed_source, source_type, failure_code, root_cause, rule_adjustment, confidence, sample_count, status, dedupe_key, evidence_json, related_entity_type, related_entity_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,1,'active',$11,$12::jsonb,$13,$14)
     ON CONFLICT (dedupe_key) DO UPDATE SET
       sample_count = agent_lessons.sample_count + 1,
       confidence = LEAST(0.98, GREATEST(agent_lessons.confidence, EXCLUDED.confidence) + 0.02),
       evidence_json = agent_lessons.evidence_json || EXCLUDED.evidence_json,
       updated_at = now()
     RETURNING id, sample_count, confidence, created_at, updated_at`,
    [
      ctx.evidence.assetClass === "indices" ? "indices_metals" : ctx.evidence.assetClass ?? categoryOf(ctx.symbol),
      ctx.symbol,
      ctx.timeframe,
      ctx.regimeTag,
      ctx.feedSource,
      sourceType,
      failureCode,
      rootCause.slice(0, 1500),
      adjustment.slice(0, 1500),
      baseConfidence,
      dedupeKey,
      JSON.stringify(evidence),
      entityType,
      entityId,
    ],
  );
  const lesson = inserted.rows[0];
  const category = (ctx.evidence.assetClass === "indices" ? "indices_metals" : ctx.evidence.assetClass ?? categoryOf(ctx.symbol)) as LessonCategory;
  const comp = componentFor(failureCode);
  const oosDelta = numericValue(ctx.evidence.oosDelta ?? ctx.evidence.oosExpectancyDelta);
  const ledger = await updateWeightLedger({
    category,
    symbol: ctx.symbol,
    regimeTag: ctx.regimeTag,
    component: comp,
    code: failureCode,
    reason: adjustment,
    lessonId: lesson.id,
    oosDelta: failureCode === "overfit_fragility" ? (oosDelta ?? -0.1) : oosDelta,
  });
  const cooldownId = await maybeCreateCooldown({
    category,
    symbol: ctx.symbol,
    failureCode,
    sourceType,
    lessonId: lesson.id,
    config,
  });

  const msg = `${sourceType} reflection on ${instrument(ctx.symbol).label} ${ctx.timeframe}: ${failureCode.replace(/_/g, " ")} (sample ${lesson.sample_count}, confidence ${(lesson.confidence * 100).toFixed(0)}%). Root cause: ${rootCause}. Advisory: ${adjustment}. Weight ledger ${ledger.status} ${ledger.adjustmentPct > 0 ? "+" : ""}${ledger.adjustmentPct}% (${ledger.sampleCount}/5 samples, cap ±15%); Risk Guard/promotion gates unchanged.${cooldownId ? " Repeated evidence created a visible advisory cooldown." : ""}`;
  await logEvent("learning", "learning.lesson_created", msg, {
    entityType: "agent_lesson",
    entityId: lesson.id,
    metadata: {
      category,
      symbol: ctx.symbol,
      timeframe: ctx.timeframe,
      regimeTag: ctx.regimeTag,
      feedSource: ctx.feedSource,
      sourceType,
      failureCode,
      sampleCount: lesson.sample_count,
      confidence: lesson.confidence,
      weightLedger: ledger,
      cooldownId,
      evidence,
      safety: { riskGuardModified: false, promotionThresholdsModified: false, paperOnlyChanged: false },
    },
  });
  return `lesson #${lesson.id} ${failureCode}, ${ledger.status}${cooldownId ? ", advisory cooldown" : ""}`;
}

function confidenceFor(source: LessonSourceType, code: LessonFailureCode): number {
  if (source === "risk_veto") return 0.88;
  if (source === "backtest_reject" || source === "oos_decay") return code === "overfit_fragility" ? 0.86 : 0.78;
  if (source === "dead_letter") return 0.62;
  return code === "other" ? 0.48 : 0.66;
}

function inferRootCause(source: LessonSourceType, code: LessonFailureCode, evidence: Record<string, unknown>, symbol: string): string {
  const inst = instrument(symbol);
  if (source === "trade_loss") {
    const pnl = numericValue(evidence.pnl);
    const r = numericValue(evidence.rMultiple);
    if (code === "spread_drag") return `Paper close friction on ${inst.label} consumed a material fraction of stop risk${r !== null ? ` (${r.toFixed(2)}R realized)` : ""}.`;
    if (code === "spike_stopout") return `Stop was reached on ${inst.label}; a spike-range filter and a fresh volatility read are needed before treating this as a clean trend failure.`;
    if (code === "regime_mismatch") return `The position thesis and the observed ${String(evidence.regimeTag ?? "current") } regime diverged${pnl !== null ? ` (realized ${pnl.toFixed(2)} account currency)` : ""}.`;
    return `Paper trade on ${inst.label} closed below plan expectancy; inspect stop distance, session regime and the next out-of-sample retest.`;
  }
  if (source === "backtest_reject") return stringValue(evidence.rejectionReasons && Array.isArray(evidence.rejectionReasons) ? evidence.rejectionReasons.join("; ") : evidence.message, `Backtest gates rejected ${inst.label} proposal.`);
  if (source === "risk_veto") return stringValue(evidence.reason ?? (Array.isArray(evidence.reasons) ? evidence.reasons.join("; ") : ""), `Risk Guard veto on ${inst.label}: action exceeded a hard portfolio constraint.`);
  if (source === "oos_decay") return `Out-of-sample expectancy slipped on ${inst.label}; a prior in-sample edge did not persist.`;
  if (source === "dead_letter") return `Agent job dead-lettered: ${stringValue(evidence.error, "max retries exhausted")}. Strategy automation remains unchanged.`;
  return `Observed ${code.replace(/_/g, " ")} on ${inst.label}.`;
}

export function normalizeLessonFilters(raw: Record<string, unknown>) {
  const category = ["crypto", "deriv", "forex", "indices_metals"].includes(String(raw.category)) ? String(raw.category) : undefined;
  const failureCode = ["spread_drag", "spike_stopout", "regime_mismatch", "proxy_flow_divergence", "overfit_fragility", "thin_session", "other"].includes(String(raw.failureCode)) ? String(raw.failureCode) : undefined;
  const status = ["active", "superseded", "verified"].includes(String(raw.status)) ? String(raw.status) : undefined;
  return { category, failureCode, status };
}

export async function listLearningData(opts: { category?: string; failureCode?: string; status?: string; limit?: number } = {}) {
  await ensureAgentSchema();
  const limit = clamp(Math.round(opts.limit ?? 100), 10, 300);
  const clauses: string[] = [];
  const params: unknown[] = [];
  const add = (field: string, value: string | undefined) => {
    if (value === undefined) return;
    params.push(value);
    clauses.push(`${field} = $${params.length}`);
  };
  add("category", opts.category);
  add("failure_code", opts.failureCode);
  add("status", opts.status);
  params.push(limit);
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const [lessons, ledger, cooldowns, counts, codes, categories] = await Promise.all([
    pool.query(`SELECT * FROM agent_lessons ${where} ORDER BY id DESC LIMIT $${params.length}`, params),
    pool.query(`SELECT * FROM agent_weight_ledger ORDER BY updated_at DESC, id DESC LIMIT 100`),
    pool.query(`UPDATE agent_learning_cooldowns SET status = 'expired', updated_at = now() WHERE status = 'active' AND expires_at <= now() RETURNING id`)
      .then(() => pool.query(`SELECT * FROM agent_learning_cooldowns WHERE status = 'active' AND expires_at > now() ORDER BY expires_at ASC LIMIT 50`)),
    pool.query(`SELECT status, count(*)::int AS n FROM agent_lessons GROUP BY status`),
    pool.query(`SELECT failure_code, count(*)::int AS n FROM agent_lessons WHERE status = 'active' GROUP BY failure_code ORDER BY count(*) DESC`),
    pool.query(`SELECT category, count(*)::int AS n FROM agent_lessons WHERE status = 'active' GROUP BY category`),
  ]);
  const countMap: Record<string, number> = { total: 0, active: 0, verified: 0, superseded: 0 };
  for (const r of counts.rows) countMap[r.status] = Number(r.n);
  countMap.total = Number(counts.rows.reduce((s, r) => s + Number(r.n), 0));
  const byFailureCode = Object.fromEntries(codes.rows.map((r) => [r.failure_code, Number(r.n)]));
  const byCategory = Object.fromEntries(categories.rows.map((r) => [r.category, Number(r.n)]));
  const ledgerStatus = await pool.query(`SELECT status, count(*)::int AS n FROM agent_weight_ledger GROUP BY status`);
  const ledgerMap = Object.fromEntries(ledgerStatus.rows.map((r) => [r.status, Number(r.n)]));

  return {
    lessons: lessons.rows.map(mapLesson),
    weightLedger: ledger.rows.map(mapWeightLedger),
    cooldowns: cooldowns.rows.map(mapCooldown),
    counts: {
      total: countMap.total,
      active: countMap.active ?? 0,
      verified: countMap.verified ?? 0,
      superseded: countMap.superseded ?? 0,
      byFailureCode,
      byCategory,
      cooldownsActive: cooldowns.rows.length,
      appliedAdjustments: ledgerMap.applied ?? 0,
      proposedAdjustments: ledgerMap.proposed ?? 0,
      decayedAdjustments: ledgerMap.decayed ?? 0,
    },
  };
}

function mapLesson(r: Record<string, unknown>): AgentLessonView {
  return {
    id: Number(r.id),
    category: String(r.category) as LessonCategory,
    symbol: String(r.symbol),
    timeframe: String(r.timeframe),
    regimeTag: String(r.regime_tag),
    feedSource: String(r.feed_source) as AgentLessonView["feedSource"],
    sourceType: String(r.source_type) as LessonSourceType,
    failureCode: String(r.failure_code) as LessonFailureCode,
    rootCause: String(r.root_cause ?? ""),
    ruleAdjustment: String(r.rule_adjustment ?? ""),
    confidence: Number(r.confidence ?? 0),
    sampleCount: Number(r.sample_count ?? 1),
    status: String(r.status) as LessonStatus,
    dedupeKey: String(r.dedupe_key),
    evidence: r.evidence_json && typeof r.evidence_json === "object" ? r.evidence_json as Record<string, unknown> : {},
    relatedEntityType: r.related_entity_type ? String(r.related_entity_type) : null,
    relatedEntityId: r.related_entity_id ? Number(r.related_entity_id) : null,
    createdAt: new Date(r.created_at as Date | string).toISOString(),
    updatedAt: new Date(r.updated_at as Date | string).toISOString(),
  };
}
function mapWeightLedger(r: Record<string, unknown>): WeightLedgerView {
  return {
    id: Number(r.id),
    category: String(r.category) as LessonCategory,
    symbol: String(r.symbol),
    regimeTag: String(r.regime_tag),
    component: String(r.component),
    adjustmentPct: Number(r.adjustment_pct ?? 0),
    sampleCount: Number(r.sample_count ?? 0),
    applied: Boolean(r.applied),
    status: String(r.status) as WeightLedgerView["status"],
    lastOosDelta: r.last_oos_delta === null ? null : numericValue(r.last_oos_delta),
    reason: String(r.reason ?? ""),
    sourceLessonId: r.source_lesson_id ? Number(r.source_lesson_id) : null,
    createdAt: new Date(r.created_at as Date | string).toISOString(),
    updatedAt: new Date(r.updated_at as Date | string).toISOString(),
  };
}
function mapCooldown(r: Record<string, unknown>): LearningCooldownView {
  return {
    id: Number(r.id),
    cooldownKey: String(r.cooldown_key),
    category: String(r.category) as LessonCategory,
    symbol: String(r.symbol),
    reason: String(r.reason),
    sourceType: String(r.source_type),
    sourceLessonId: r.source_lesson_id ? Number(r.source_lesson_id) : null,
    status: String(r.status) as LearningCooldownView["status"],
    startsAt: new Date(r.starts_at as Date | string).toISOString(),
    expiresAt: new Date(r.expires_at as Date | string).toISOString(),
    createdAt: new Date(r.created_at as Date | string).toISOString(),
  };
}

export async function updateLessonStatus(id: number, status: LessonStatus, note?: string) {
  await ensureAgentSchema();
  const valid = new Set<LessonStatus>(["active", "superseded", "verified"]);
  if (!Number.isInteger(id) || id <= 0 || !valid.has(status)) return { ok: false as const, status: 400, error: "Invalid lesson id or status." };
  const res = await pool.query(`UPDATE agent_lessons SET status = $2, updated_at = now() WHERE id = $1 RETURNING *`, [id, status]);
  if (!res.rows[0]) return { ok: false as const, status: 404, error: `Lesson #${id} not found.` };
  await logEvent("learning", status === "verified" ? "learning.lesson_verified" : status === "superseded" ? "learning.lesson_superseded" : "learning.lesson_reactivated", `Lesson #${id} marked ${status}.${note ? ` Note: ${note.slice(0, 300)}` : ""}`, { entityType: "agent_lesson", entityId: id, metadata: { status, note: note?.slice(0, 300), actor: "human" } });
  return { ok: true as const, lesson: mapLesson(res.rows[0]) };
}

export async function getLearningCounts(): Promise<LessonCounts> {
  return (await listLearningData({ limit: 10 })).counts;
}
