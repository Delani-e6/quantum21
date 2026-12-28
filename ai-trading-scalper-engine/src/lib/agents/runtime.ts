// Agent runtime: job handlers, atomic queue tick, background worker and the
// status snapshot consumed by the API + Agent Operations UI.

import { pool } from "@/db";
import { fmtUsd, INSTRUMENTS, TIMEFRAMES, analyze, clamp, instrument, isMarketCategory, sessionInfo } from "@/lib/engine";
import { getCandles } from "@/lib/market";
import { startAlertWatcher } from "@/lib/alert-watcher";
import { evaluateGates, runRulesBacktest, summarizeMetricsForUi, validateRuleParams } from "./backtest";
import { fetchAgentCounts, getAgentBrief, runCoordinatorAgent } from "./coordinator";
import {
  AgentJobRow,
  PermanentJobError,
  claimNextJob,
  enqueueJob,
  ensureAgentSchema,
  ensureCadenceJobs,
  getAgentConfig,
  getQueueCounts,
  logEvent,
  markJobCompleted,
  markJobFailed,
  reclaimStaleJobs,
  updateAgentConfig,
} from "./db";
import { activeSearchProvider, normalizeRules, runResearchAgent } from "./research";
import { evaluateRiskGuard } from "./risk";
import { runLearningReflect } from "./learning";
import { enqueueLearningReflect, listLearningData } from "./learning";
import {
  AgentConfig,
  AgentEventView,
  AgentJobView,
  AgentStatus,
  BacktestRunView,
  CoordinatorSummary,
  JobType,
  ProposalView,
  RegimeInstrument,
  RegimeSnapshot,
  RiskState,
  StrategyRules,
} from "./types";

export const STALE_AFTER_SEC = 300;

export function backgroundEnabled(): boolean {
  return process.env.TALON_AGENT_WORKER !== "0";
}
export function tickIntervalMs(): number {
  return clamp(Number(process.env.TALON_AGENT_TICK_MS ?? 20000), 5000, 300000);
}
export function dataModeLabel(): "live" | "live-with-synthetic-fallback" {
  return process.env.TALON_AGENT_DATA === "synthetic" ? "live-with-synthetic-fallback" : "live-with-synthetic-fallback";
}

// ---------------------------------------------------------------------------
// Backtest & Validation agent
// ---------------------------------------------------------------------------
type ProposalDbRow = { id: number; name: string; asset_scope: string; timeframe: string; rules_json: unknown; status: string };

async function handleBacktest(job: AgentJobRow, config: AgentConfig): Promise<string> {
  const proposalId = Number(job.payload_json?.proposalId);
  if (!Number.isInteger(proposalId) || proposalId <= 0) {
    throw new PermanentJobError("backtest.run requires a numeric payload.proposalId");
  }
  const found = await pool.query<ProposalDbRow>(`SELECT id, name, asset_scope, timeframe, rules_json, status FROM strategy_proposals WHERE id = $1`, [proposalId]);
  const proposal = found.rows[0];
  if (!proposal) throw new Error(`Proposal #${proposalId} not found`);

  if (proposal.status === "active" || proposal.status === "retired") {
    await logEvent("backtest", "backtest.skipped", `Backtest skipped for proposal #${proposalId} “${proposal.name}” — strategy is already ${proposal.status}.`, {
      entityType: "strategy_proposal", entityId: proposalId, metadata: { status: proposal.status },
    });
    return `skipped (${proposal.status})`;
  }

  const rules = normalizeRules(proposal.rules_json);
  const symbols = String(proposal.asset_scope).split(",").map((s) => s.trim()).filter(Boolean);
  if (!symbols.length) throw new PermanentJobError("Proposal has an empty asset_scope");
  const tf = TIMEFRAMES.some((t) => t.id === proposal.timeframe) ? proposal.timeframe : "5m";
  const hasNonCrypto = symbols.some((s) => instrument(s).category !== "crypto");
  const avgAssetCostBps = symbols.reduce((acc, s) => acc + instrument(s).costBps, 0) / symbols.length;
  const useDefaultAssetCost = hasNonCrypto && job.payload_json?.feesBps === undefined && job.payload_json?.slippageBps === undefined;
  const costs = useDefaultAssetCost
    ? { feesBps: Number((avgAssetCostBps * 0.35).toFixed(2)), slippageBps: Number((avgAssetCostBps * 0.15).toFixed(2)) }
    : {
        feesBps: clamp(Number(job.payload_json?.feesBps ?? config.costs.feesBps) || 0, 0, 50),
        slippageBps: clamp(Number(job.payload_json?.slippageBps ?? config.costs.slippageBps) || 0, 0, 50),
      };
  const dataSource = job.payload_json?.dataSource === "synthetic" ? "synthetic" : "auto";

  await pool.query(`UPDATE strategy_proposals SET status = 'backtesting', updated_at = now() WHERE id = $1 AND status IN ('proposed','rejected','backtesting')`, [proposalId]);
  await logEvent("backtest", "backtest.started", `Validating proposal #${proposalId} “${proposal.name}” on ${symbols.join("/")} ${tf} (${rules.strategy}${dataSource === "synthetic" ? ", synthetic candles" : ""}).`, {
    entityType: "strategy_proposal", entityId: proposalId,
    metadata: { strategy: rules.strategy, direction: rules.direction, params: rules.params, symbols, timeframe: tf, costs, dataSource, thresholds: config.thresholds },
  });

  const { metrics } = await runRulesBacktest(symbols, tf, rules, costs, { limit: 1000, dataSource });
  const paramIssues = validateRuleParams(rules);
  const reasons = evaluateGates(metrics, config.thresholds, paramIssues);
  const passed = reasons.length === 0;
  const summaryMetrics = summarizeMetricsForUi(metrics);

  const run = await pool.query<{ id: number }>(
    `INSERT INTO backtest_runs (strategy_proposal_id, dataset_range, fees_bps, slippage_bps, metrics_json, passed, rejection_reasons_json)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7::jsonb) RETURNING id`,
    [proposalId, metrics.sampleRange, costs.feesBps, costs.slippageBps, JSON.stringify(metrics), passed, JSON.stringify(reasons)],
  );
  const runId = run.rows[0]?.id ?? 0;

  await pool.query(`UPDATE strategy_proposals SET status = $2, updated_at = now() WHERE id = $1 AND status NOT IN ('active','retired')`, [proposalId, passed ? "approved" : "rejected"]);

  await logEvent(
    "backtest",
    "backtest.completed",
    `Backtest #${runId} for “${proposal.name}”: ${passed ? "PASSED" : "FAILED"} — ${metrics.trades} trades, win ${metrics.winRatePct.toFixed(0)}%, PF ${metrics.profitFactor.toFixed(2)}, expectancy ${metrics.expectancyR.toFixed(3)}R, max DD ${metrics.maxDrawdownPct.toFixed(1)}%, OOS ${metrics.outOfSample.expectancyR.toFixed(3)}R (${metrics.outOfSample.trades} trades), cost ${metrics.avgCostR.toFixed(2)}R/trade, data ${metrics.dataSource}.`,
    {
      entityType: "strategy_proposal", entityId: proposalId,
      metadata: { runId, passed, rejectionReasons: reasons, summary: summaryMetrics, dataSource: metrics.dataSource, sampleRange: metrics.sampleRange },
    },
  );
  if (passed) {
    await logEvent("backtest", "proposal.approved", `“${proposal.name}” cleared every validation gate and is awaiting ${config.humanInLoop ? "human activation" : "promotion"}.`, {
      entityType: "strategy_proposal", entityId: proposalId, metadata: { runId, summary: summaryMetrics },
    });
  } else {
    await logEvent("backtest", "proposal.rejected", `“${proposal.name}” rejected: ${reasons.join(" · ")}`, {
      entityType: "strategy_proposal", entityId: proposalId, metadata: { runId, reasons, summary: summaryMetrics },
    });
    const oosDecay =
      (metrics.inSample.expectancyR > 0 && metrics.outOfSample.expectancyR < metrics.inSample.expectancyR - 0.25) ||
      reasons.some((r) => /out.of.sample|curve.fit/i.test(r));
    await enqueueLearningReflect({
      sourceType: oosDecay ? "oos_decay" : "backtest_reject",
      entityType: "backtest_run",
      entityId: runId,
      symbol: symbols[0],
      timeframe: tf,
      feedSource: metrics.dataSource.includes("BINANCE") ? "BINANCE" : metrics.dataSource.includes("DERIV") ? "DERIV" : metrics.dataSource.includes("YAHOO") ? "YAHOO" : "SIM",
      rootCause: reasons.join("; "),
      failureCode: oosDecay ? "overfit_fragility" : undefined,
      evidence: {
        proposalId,
        runId,
        proposalName: proposal.name,
        symbols,
        strategy: rules.strategy,
        rejectionReasons: reasons,
        inSample: metrics.inSample,
        outOfSample: metrics.outOfSample,
        metrics: summaryMetrics,
        oosDelta: metrics.outOfSample.expectancyR - metrics.inSample.expectancyR,
      },
    });
  }
  return passed ? `approved (PF ${metrics.profitFactor.toFixed(2)}, ${metrics.trades} trades)` : `rejected (${reasons.length} gate${reasons.length === 1 ? "" : "s"})`;
}

// ---------------------------------------------------------------------------
// Market & Regime agent
// ---------------------------------------------------------------------------
async function handleMarketRegime(job: AgentJobRow, config: AgentConfig): Promise<string> {
  const tf = "15m";
  const rawCat = job.payload_json?.category;
  const category = isMarketCategory(rawCat) ? rawCat : "all";
  const universe = category === "all" ? INSTRUMENTS : INSTRUMENTS.filter((i) => i.category === category);
  const sources = new Set<string>();

  const settled = await Promise.all(
    universe.map(async (inst): Promise<RegimeInstrument | null> => {
      try {
        const { candles, source } = await getCandles(inst.symbol, tf, 200);
        sources.add(source === "BINANCE" ? "binance" : source === "DERIV" ? "deriv" : source === "YAHOO" ? "yahoo" : "sim");
        const a = analyze(candles, inst.symbol, tf);
        const cap = inst.category === "crypto" ? Math.min(config.risk.maxAtrPctForEntry, inst.atrCapPct) : inst.atrCapPct;
        return {
          symbol: inst.symbol,
          label: inst.label,
          category: inst.category,
          source,
          price: a.price,
          regime: a.regime,
          bias: a.bias === "NO TRADE" ? a.lean : a.bias,
          atrPct: a.ind.atrPct,
          atrCapPct: cap,
          costBps: inst.costBps,
          adx: a.ind.adx,
          rsi: a.ind.rsi,
          vwapDist: a.ind.vwapDist,
          highVolatility: a.ind.atrPct > cap,
        };
      } catch (err) {
        await logEvent("market_regime", "regime.symbol_failed", `Regime read failed for ${inst.label}: ${err instanceof Error ? err.message : "unknown error"}`, { metadata: { symbol: inst.symbol } });
        return null;
      }
    }),
  );
  const instruments = settled.filter((x): x is RegimeInstrument => x !== null);
  const session = sessionInfo();
  const trending = instruments.filter((i) => /trend/i.test(i.regime));
  const ranging = instruments.filter((i) => !/trend/i.test(i.regime));
  const highVolatility = instruments.filter((i) => i.highVolatility).map((i) => i.symbol);
  const dataSource = Array.from(sources).join("+") || "none";
  const scopeLabel = category === "all" ? `all ${instruments.length} markets` : `${category} (${instruments.length})`;
  const summary = `Regime scan (${scopeLabel}): ${trending.length} trending (${trending.slice(0, 3).map((i) => i.label.split("/")[0]).join(", ") || "none"}), ${ranging.length} range/coiled · ${session.name} (${session.quality}) · high volatility: ${highVolatility.length ? highVolatility.slice(0, 4).map((s) => instrument(s).short).join(", ") : "none"} · data ${dataSource}.`;
  const snapshot: RegimeSnapshot = {
    generatedAt: new Date().toISOString(),
    timeframe: tf,
    category,
    session: { name: session.name, quality: session.quality },
    summary,
    instruments,
    highVolatility,
    source: dataSource,
  };
  await updateAgentConfig({ regime: snapshot });
  await logEvent("market_regime", "regime.snapshot", summary, {
    metadata: { timeframe: tf, category, session, trending: trending.length, ranging: ranging.length, highVolatility, dataSource, instruments: instruments.map((i) => ({ symbol: i.symbol, category: i.category, source: i.source, regime: i.regime, atrPct: Number(i.atrPct.toFixed(2)), atrCapPct: i.atrCapPct, adx: Number(i.adx.toFixed(1)), bias: i.bias })) },
  });
  if (highVolatility.length) {
    await logEvent("market_regime", "regime.high_volatility", `${highVolatility.length} instrument(s) above their asset-class ATR comfort band (${highVolatility.slice(0, 5).map((s) => instrument(s).short).join(", ")}) — risk guard requires reduced size or stands down per symbol.`, {
      metadata: { highVolatility },
    });
  }
  return `${instruments.length} instruments · ${trending.length} trending · ${highVolatility.length} high-vol`;
}

// ---------------------------------------------------------------------------
// Job dispatcher + tick
// ---------------------------------------------------------------------------
export type TickJobResult = { jobId: number; jobType: string; agentRole: string; status: string; message: string; error?: string };
export type TickResult = {
  paused: boolean;
  skipped?: boolean;
  processed: number;
  reclaimed: number;
  cadence: string[];
  jobs: TickJobResult[];
  message: string;
  counts: Record<string, number>;
  tickAt: string;
};

async function executeJob(job: AgentJobRow, workerId: string, config: AgentConfig): Promise<TickJobResult> {
  try {
    let message = "";
    switch (job.job_type as JobType) {
      case "research.scan":
        message = await (async () => {
          const r = await runResearchAgent(job, config);
          return `${r.created.length} proposal(s) created, ${r.deduped} deduped, ${r.queuedBacktests} backtest job(s) queued`;
        })();
        break;
      case "backtest.run":
        message = await handleBacktest(job, config);
        break;
      case "market_regime.scan":
        message = await handleMarketRegime(job, config);
        break;
      case "risk_guard.evaluate":
        message = await (async () => {
          const state = await evaluateRiskGuard(config, { intent: "state", actor: "agent" });
          return `decision ${state.decision}${state.standDown ? " (stand-down)" : ""} — ${state.reasons[0] ?? "all hard rules clear"}`;
        })();
        break;
      case "coordinator.summarize":
        message = await (async () => {
          const s = await runCoordinatorAgent(job, config);
          return s.headline;
        })();
        break;
      case "learning.reflect":
        message = await runLearningReflect(job, config);
        break;
      default:
        throw new PermanentJobError(`Unknown job type “${job.job_type}”`);
    }
    const ok = await markJobCompleted(job.id, workerId, message);
    if (ok) {
      await logEvent(job.agent_role, "job.completed", `${job.job_type} #${job.id} completed (attempt ${job.attempts}/${job.max_attempts}): ${message}`, {
        entityType: "agent_job", entityId: job.id, metadata: { jobType: job.job_type, attempts: job.attempts },
      });
    }
    return { jobId: job.id, jobType: job.job_type, agentRole: job.agent_role, status: "completed", message };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const permanent = (err as { permanent?: boolean }).permanent === true;
    const outcome = await markJobFailed(job.id, workerId, msg, { permanent });
    const status = outcome?.status ?? "failed";
    if (outcome) {
      await logEvent(
        job.agent_role,
        status === "dead_letter" ? "job.dead_lettered" : "job.retry_scheduled",
        status === "dead_letter"
          ? `${job.job_type} #${job.id} dead-lettered after ${job.attempts}/${job.max_attempts} attempts: ${msg}`
          : `${job.job_type} #${job.id} failed (attempt ${job.attempts}/${job.max_attempts}), retry at ${outcome.runAfter ?? "later"}: ${msg}`,
        { entityType: "agent_job", entityId: job.id, metadata: { jobType: job.job_type, attempts: job.attempts, maxAttempts: job.max_attempts, error: msg, permanent, newStatus: status } },
      );
      if (status === "dead_letter" && job.job_type !== "learning.reflect") {
        await enqueueLearningReflect({
          sourceType: "dead_letter",
          entityType: "agent_job",
          entityId: job.id,
          symbol: typeof job.payload_json?.symbol === "string" ? job.payload_json.symbol : "BTCUSDT",
          timeframe: typeof job.payload_json?.timeframe === "string" ? job.payload_json.timeframe : "5m",
          rootCause: msg,
          evidence: { jobType: job.job_type, agentRole: job.agent_role, attempts: job.attempts, maxAttempts: job.max_attempts, error: msg },
        });
      }
    }
    return { jobId: job.id, jobType: job.job_type, agentRole: job.agent_role, status, message: msg, error: msg };
  }
}

let tickInFlight = false;

export async function runTick(opts: { max?: number; force?: boolean; workerId?: string } = {}): Promise<TickResult> {
  await ensureAgentSchema();
  const config = await getAgentConfig();
  const forced = !!opts.force;
  const tickAt = new Date().toISOString();

  if (config.paused && !forced) {
    const counts = await getQueueCounts();
    return { paused: true, processed: 0, reclaimed: 0, cadence: [], jobs: [], message: "Worker paused — resume to let agents process the queue.", counts, tickAt };
  }
  if (tickInFlight) {
    const counts = await getQueueCounts();
    return { paused: false, skipped: true, processed: 0, reclaimed: 0, cadence: [], jobs: [], message: "A tick is already running in this process.", counts, tickAt };
  }
  tickInFlight = true;
  try {
    const workerId = opts.workerId ?? `worker-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
    const reclaimed = await reclaimStaleJobs(STALE_AFTER_SEC, workerId);
    const cadence = config.paused ? [] : ((await ensureCadenceJobs(config)) as string[]);
    const max = clamp(Math.round(opts.max ?? 3), 1, 10);
    const jobs: TickJobResult[] = [];
    for (let k = 0; k < max; k++) {
      const job = await claimNextJob(workerId);
      if (!job) break;
      const result = await executeJob(job, workerId, config);
      jobs.push(result);
    }
    await updateAgentConfig({ lastTickAt: new Date() });
    const counts = await getQueueCounts();
    const ok = jobs.filter((j) => j.status === "completed").length;
    const failed = jobs.length - ok;
    return {
      paused: false,
      processed: jobs.length,
      reclaimed,
      cadence,
      jobs,
      message: jobs.length
        ? `Processed ${jobs.length} job(s): ${ok} completed, ${failed} failed/retried.${cadence.length ? ` Enqueued cadence: ${cadence.join(", ")}.` : ""}`
        : `Queue idle — nothing due.${cadence.length ? ` Enqueued cadence: ${cadence.join(", ")}.` : ""}`,
      counts,
      tickAt,
    };
  } finally {
    tickInFlight = false;
  }
}

// ---------------------------------------------------------------------------
// Background worker (no browser tab required). Started lazily from API routes
// so it never runs during `next build`.
// ---------------------------------------------------------------------------
const globalWorker = globalThis as typeof globalThis & { __talonAgentWorker?: { timer: NodeJS.Timeout | null; startedAt: number } };

export function ensureBackgroundWorker(): void {
  startAlertWatcher(); // phone alerts must not depend on the agent worker being enabled
  if (!backgroundEnabled() || typeof window !== "undefined") return;
  if (globalWorker.__talonAgentWorker?.timer) return;
  const state = { timer: null as NodeJS.Timeout | null, startedAt: Date.now() };
  globalWorker.__talonAgentWorker = state;
  const loop = async () => {
    try {
      const cfg = await getAgentConfig();
      if (cfg.autoTick && !cfg.paused) await runTick({ max: 3, force: false });
    } catch (err) {
      console.warn("[agents] background tick failed:", err instanceof Error ? err.message : err);
    }
  };
  const boot = setTimeout(() => { void loop(); }, 5000);
  boot.unref?.();
  state.timer = setInterval(() => { void loop(); }, tickIntervalMs());
  state.timer.unref?.();
}

// ---------------------------------------------------------------------------
// Human-in-the-loop proposal actions
// ---------------------------------------------------------------------------
export type ProposalAction = "activate" | "approve_override" | "reject" | "retire" | "revalidate";

export async function actOnProposal(input: { id: number; action: ProposalAction; note?: string }): Promise<{ ok: boolean; status?: number; message: string; proposalStatus?: string; reasons?: string[] }> {
  await ensureAgentSchema();
  const config = await getAgentConfig();
  const found = await pool.query<ProposalDbRow & { summary: string }>(`SELECT id, name, asset_scope, timeframe, rules_json, status, summary FROM strategy_proposals WHERE id = $1`, [input.id]);
  const p = found.rows[0];
  if (!p) return { ok: false, status: 404, message: `Proposal #${input.id} not found.` };
  const insertEvent = (role: "coordinator" | "risk_guard" | "research" | "backtest", type: string, message: string, metadata: Record<string, unknown> = {}) =>
    logEvent(role, type, message, { entityType: "strategy_proposal", entityId: p.id, metadata: { actor: "human", ...metadata } });

  if (input.action === "approve_override") {
    if (!["proposed", "backtesting", "rejected"].includes(p.status)) {
      return { ok: false, status: 409, message: `Proposal is ${p.status}; override approval only applies to proposed, backtesting or rejected strategies.` };
    }
    const latest = await pool.query<{ id: number; passed: boolean; rejection_reasons_json: string[] | null }>(
      `SELECT id, passed, rejection_reasons_json FROM backtest_runs WHERE strategy_proposal_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`,
      [p.id],
    );
    const run = latest.rows[0];
    if (!run) return { ok: false, status: 409, message: "No backtest exists yet — enqueue or wait for validation before overriding." };
    if (!input.note || input.note.trim().length < 6) {
      return { ok: false, status: 400, message: "An override needs a written reason (at least 6 characters). That's the point of an override." };
    }
    await pool.query(`UPDATE strategy_proposals SET status = 'approved', updated_at = now() WHERE id = $1`, [p.id]);
    await insertEvent("coordinator", "proposal.human_override_approved", `Human override approved “${p.name}” despite failed gates. Reason: ${input.note.trim()}`, {
      runId: run.id, failedGates: run.rejection_reasons_json ?? [],
    });
    return { ok: true, message: `Override recorded. “${p.name}” is approved and still needs an explicit activation.`, proposalStatus: "approved" };
  }

  if (input.action === "activate") {
    if (p.status === "active") return { ok: true, message: "Already active.", proposalStatus: "active" };
    if (p.status !== "approved") {
      return { ok: false, status: 409, message: `Only approved strategies can be activated (currently ${p.status}). A rejected strategy needs an override approval first.` };
    }
    const latest = await pool.query<{ id: number; passed: boolean }>(`SELECT id, passed FROM backtest_runs WHERE strategy_proposal_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`, [p.id]);
    const override = await pool.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM agent_events WHERE event_type = 'proposal.human_override_approved' AND entity_type = 'strategy_proposal' AND entity_id = $1`,
      [p.id],
    );
    // A strategy whose gates failed can only be activated after an explicit, reasoned
    // human override has been recorded. The risk guard still gets the final say.
    const wasOverridden = Number(override.rows[0]?.n ?? 0) > 0;
    if (!latest.rows[0]?.passed && !wasOverridden) return { ok: false, status: 409, message: "Latest backtest did not pass — cannot activate." };
    if (!wasOverridden && latest.rows[0]?.passed) {
      /* normal path: passed gates and no override on record */
    }
    const guard = await evaluateRiskGuard(config, { intent: "activate_strategy", proposalStatus: p.status, proposalName: p.name, actor: "human" });
    if (guard.decision === "veto") {
      return { ok: false, status: 409, message: `Risk guard veto: ${guard.reasons.join("; ")}`, reasons: guard.reasons };
    }
    await pool.query(`UPDATE strategy_proposals SET status = 'active', updated_at = now() WHERE id = $1 AND status = 'approved'`, [p.id]);
    await insertEvent("coordinator", "proposal.activated", `“${p.name}” activated by a human${config.humanInLoop ? " (human-in-the-loop required)" : ""}${wasOverridden ? " under a recorded override" : ""}. Risk guard: ${guard.decision}.`, {
      runId: latest.rows[0]?.id ?? null, riskDecision: guard.decision, humanInLoop: config.humanInLoop, override: wasOverridden,
    });
    return { ok: true, message: `“${p.name}” is now active (${p.asset_scope} ${p.timeframe}). Guard: ${guard.decision}.`, proposalStatus: "active" };
  }

  if (input.action === "reject") {
    if (["active"].includes(p.status)) return { ok: false, status: 409, message: "Retire an active strategy instead of rejecting it." };
    await pool.query(`UPDATE strategy_proposals SET status = 'rejected', updated_at = now() WHERE id = $1`, [p.id]);
    await insertEvent("coordinator", "proposal.rejected", `“${p.name}” manually rejected.${input.note ? ` Note: ${input.note.trim()}` : ""}`, { previousStatus: p.status });
    return { ok: true, message: `“${p.name}” marked rejected.`, proposalStatus: "rejected" };
  }

  if (input.action === "retire") {
    if (!["active", "approved"].includes(p.status)) {
      return { ok: false, status: 409, message: `Only approved or active strategies can be retired (currently ${p.status}).` };
    }
    await pool.query(`UPDATE strategy_proposals SET status = 'retired', updated_at = now() WHERE id = $1`, [p.id]);
    await insertEvent("coordinator", "proposal.retired", `“${p.name}” retired${p.status === "active" ? " (paused from production)" : ""}.${input.note ? ` Note: ${input.note.trim()}` : ""}`, { previousStatus: p.status });
    return { ok: true, message: `“${p.name}” retired.`, proposalStatus: "retired" };
  }

  if (input.action === "revalidate") {
    if (["active", "retired"].includes(p.status)) return { ok: false, status: 409, message: "Retired or active strategies aren't re-validated automatically." };
    await pool.query(`UPDATE strategy_proposals SET status = 'proposed', updated_at = now() WHERE id = $1`, [p.id]);
    const job = await enqueueJob({ type: "backtest.run", payload: { proposalId: p.id, dataSource: "auto" } });
    await insertEvent("backtest", "proposal.revalidated", `Re-validation queued for “${p.name}” (job #${job.id}).`, { jobId: job.id });
    return { ok: true, message: `Re-validation queued as job #${job.id}.`, proposalStatus: "proposed" };
  }

  return { ok: false, status: 400, message: "Unsupported action." };
}

// ---------------------------------------------------------------------------
// Status snapshot (polled by the Agent Operations UI)
// ---------------------------------------------------------------------------
type ProposalJoinRow = {
  id: number; parent_strategy_id: number | null; name: string; summary: string; asset_scope: string; timeframe: string;
  rules_json: unknown; source_urls_json: unknown; status: string; origin: string; created_at: Date; updated_at: Date;
  backtest_count: number; bt_id: number | null; bt_dataset_range: string | null; bt_fees_bps: number | null; bt_slippage_bps: number | null;
  bt_metrics_json: unknown; bt_passed: boolean | null; bt_rejection_reasons_json: unknown; bt_created_at: Date | null;
};
type EventDbRow = { id: number; agent_role: string; event_type: string; entity_type: string | null; entity_id: number | null; message: string; metadata_json: unknown; created_at: Date };
type JobDbRow = { id: number; agent_role: string; job_type: string; payload_json: unknown; status: string; attempts: number; max_attempts: number; run_after: Date; locked_by: string | null; locked_at: Date | null; error_message: string | null; created_at: Date; updated_at: Date };

const toIso = (d: Date | string | null | undefined): string => (d ? new Date(d).toISOString() : new Date(0).toISOString());

function mapRun(row: { id: number; strategyProposalId: number; datasetRange: string; feesBps: number; slippageBps: number; metrics: unknown; passed: boolean; reasons: unknown; createdAt: Date | string }): BacktestRunView {
  return {
    id: row.id,
    strategyProposalId: row.strategyProposalId,
    datasetRange: row.datasetRange,
    feesBps: row.feesBps,
    slippageBps: row.slippageBps,
    metrics: (row.metrics ?? {}) as BacktestRunView["metrics"],
    passed: row.passed,
    rejectionReasons: Array.isArray(row.reasons) ? row.reasons.map(String) : [],
    createdAt: toIso(row.createdAt),
  };
}

function mapProposal(r: ProposalJoinRow): ProposalView {
  const rules: StrategyRules = normalizeRules(r.rules_json);
  const latest =
    r.bt_id !== null
      ? mapRun({
          id: r.bt_id, strategyProposalId: r.id, datasetRange: r.bt_dataset_range ?? "", feesBps: r.bt_fees_bps ?? 0, slippageBps: r.bt_slippage_bps ?? 0,
          metrics: r.bt_metrics_json, passed: !!r.bt_passed, reasons: r.bt_rejection_reasons_json, createdAt: r.bt_created_at ?? r.updated_at,
        })
      : null;
  return {
    id: r.id,
    parentStrategyId: r.parent_strategy_id,
    name: r.name,
    summary: r.summary,
    assetScope: r.asset_scope,
    timeframe: r.timeframe,
    rules,
    sourceUrls: Array.isArray(r.source_urls_json) ? (r.source_urls_json as string[]).map(String) : [],
    status: r.status as ProposalView["status"],
    origin: r.origin,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
    backtestCount: Number(r.backtest_count ?? 0),
    latestBacktest: latest,
  };
}

export async function getAgentStatus(): Promise<AgentStatus> {
  await ensureAgentSchema();
  const config = await getAgentConfig();
  const [counts, proposalsRes, eventsRes, jobsRes, runsRes, queueInfo, learning] = await Promise.all([
    fetchAgentCounts(),
    pool.query<ProposalJoinRow>(
      `SELECT p.id, p.parent_strategy_id, p.name, p.summary, p.asset_scope, p.timeframe, p.rules_json, p.source_urls_json,
              p.status, p.origin, p.created_at, p.updated_at,
              (SELECT count(*) FROM backtest_runs r WHERE r.strategy_proposal_id = p.id)::int AS backtest_count,
              b.id AS bt_id, b.dataset_range AS bt_dataset_range, b.fees_bps AS bt_fees_bps, b.slippage_bps AS bt_slippage_bps,
              b.metrics_json AS bt_metrics_json, b.passed AS bt_passed, b.rejection_reasons_json AS bt_rejection_reasons_json, b.created_at AS bt_created_at
       FROM strategy_proposals p
       LEFT JOIN LATERAL (
         SELECT * FROM backtest_runs r WHERE r.strategy_proposal_id = p.id ORDER BY r.created_at DESC, r.id DESC LIMIT 1
       ) b ON true
       ORDER BY p.updated_at DESC, p.id DESC LIMIT 120`,
    ),
    pool.query<EventDbRow>(`SELECT id, agent_role, event_type, entity_type, entity_id, message, metadata_json, created_at FROM agent_events ORDER BY id DESC LIMIT 80`),
    pool.query<JobDbRow>(
      `SELECT id, agent_role, job_type, payload_json, status, attempts, max_attempts, run_after, locked_by, locked_at, error_message, created_at, updated_at
       FROM agent_jobs ORDER BY id DESC LIMIT 40`,
    ),
    pool.query<{ id: number; strategy_proposal_id: number; dataset_range: string; fees_bps: number; slippage_bps: number; metrics_json: unknown; passed: boolean; rejection_reasons_json: unknown; created_at: Date }>(
      `SELECT id, strategy_proposal_id, dataset_range, fees_bps, slippage_bps, metrics_json, passed, rejection_reasons_json, created_at
       FROM backtest_runs ORDER BY id DESC LIMIT 25`,
    ),
    pool.query<{ oldest: Date | null; stale: string }>(
      `SELECT (SELECT min(created_at) FROM agent_jobs WHERE status = 'queued') AS oldest,
              (SELECT count(*)::text FROM agent_jobs WHERE status = 'running' AND locked_at < now() - ($1 || ' seconds')::interval) AS stale`,
      [String(STALE_AFTER_SEC)],
    ),
    listLearningData({ limit: 100 }),
  ]);

  const jobsCounts = await getQueueCounts();
  const proposals = proposalsRes.rows.map(mapProposal);
  const recentRuns = runsRes.rows.map((r) =>
    mapRun({ id: r.id, strategyProposalId: r.strategy_proposal_id, datasetRange: r.dataset_range, feesBps: r.fees_bps, slippageBps: r.slippage_bps, metrics: r.metrics_json, passed: r.passed, reasons: r.rejection_reasons_json, createdAt: r.created_at }),
  );
  const events: AgentEventView[] = eventsRes.rows.map((e) => ({
    id: e.id, agentRole: e.agent_role as AgentEventView["agentRole"], eventType: e.event_type,
    entityType: e.entity_type, entityId: e.entity_id, message: e.message,
    metadata: (e.metadata_json ?? {}) as Record<string, unknown>, createdAt: toIso(e.created_at),
  }));
  const jobs: AgentJobView[] = jobsRes.rows.map((j) => ({
    id: j.id, agentRole: j.agent_role as AgentJobView["agentRole"], jobType: j.job_type, status: j.status as AgentJobView["status"],
    attempts: j.attempts, maxAttempts: j.max_attempts, runAfter: toIso(j.run_after), lockedBy: j.locked_by, lockedAt: j.locked_at ? toIso(j.locked_at) : null,
    errorMessage: j.error_message, payload: (j.payload_json ?? {}) as Record<string, unknown>, createdAt: toIso(j.created_at), updatedAt: toIso(j.updated_at),
  }));
  const oldest = queueInfo.rows[0]?.oldest ?? null;
  const risk: RiskState | null = config.riskState;
  const summary: CoordinatorSummary | null = config.summary;
  const provider = activeSearchProvider();

  return {
    config,
    queue: {
      ...jobsCounts,
      proposed: counts.proposed,
      backtesting: counts.backtesting,
      approved: counts.approved,
      rejected: counts.rejected,
      active: counts.active,
      retired: counts.retired,
      oldestQueuedAgeSec: oldest ? Math.max(0, Math.round((Date.now() - new Date(oldest).getTime()) / 1000)) : null,
      staleRunning: Number(queueInfo.rows[0]?.stale ?? 0),
    },
    worker: {
      background: backgroundEnabled(),
      paused: config.paused,
      autoTick: config.autoTick,
      tickIntervalMs: tickIntervalMs(),
      lastTickAt: config.lastTickAt,
      staleAfterSec: STALE_AFTER_SEC,
    },
    proposals,
    activeStrategies: proposals.filter((p) => p.status === "active"),
    recentRuns,
    lessons: learning.lessons,
    weightLedger: learning.weightLedger,
    learningCooldowns: learning.cooldowns,
    lessonCounts: learning.counts,
    events,
    jobs,
    risk,
    summary,
    regime: config.regime,
    capabilities: {
      searchProvider: provider,
      searchConfigured: provider !== "none",
      dataMode: dataModeLabel(),
      env: { tavily: !!process.env.TAVILY_API_KEY, brave: !!process.env.BRAVE_SEARCH_API_KEY, openai: !!process.env.OPENAI_API_KEY, gemini: !!process.env.GEMINI_API_KEY },
    },
    generatedAt: new Date().toISOString(),
  };
}

/** Voice/UI bridge: concise high-signal brief from the coordinator. */
export async function getAgentVoiceBrief(): Promise<{ text: string; speech: string; summary: CoordinatorSummary }> {
  const { summary } = await getAgentBrief();
  return { text: summary.text, speech: summary.speech, summary };
}

export function costSummary(config: AgentConfig): string {
  void config;
  return `fees ${config.costs.feesBps}bps + slippage ${config.costs.slippageBps}bps per side`;
}

export function statusLabelForVeto(state: RiskState): string {
  return `${state.decision.toUpperCase()} · exposure ${fmtUsd(state.metrics.portfolioRiskUsd)}`;
}

// Re-export helpers used by API routes.
export { enqueueJob, getAgentConfig, updateAgentConfig, logEvent, evaluateGates, summarizeMetricsForUi };
