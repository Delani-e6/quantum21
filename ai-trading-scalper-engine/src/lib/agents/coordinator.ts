// Desk Coordinator / voice bridge: aggregates the queue, proposal pipeline,
// backtest outcomes and risk state into concise, high-signal summaries.
// Also owns the optional auto-promote rule (strict thresholds + human-in-loop off).

import { pool } from "@/db";
import { toSpokenText } from "@/lib/assistant";
import { BacktestMetrics, evaluateGates } from "./backtest";
import { AgentJobRow, getAgentConfig, getQueueCounts, logEvent, updateAgentConfig } from "./db";
import { normalizeRules } from "./research";
import { evaluateRiskGuard } from "./risk";
import { AgentConfig, CoordinatorSummary } from "./types";

type Counts = CoordinatorSummary["counts"];

type ApprovedRow = { id: number; name: string; timeframe: string; asset_scope: string; updated_at: Date; metrics_json: unknown; run_id: number | null };

export async function fetchAgentCounts(): Promise<Counts> {
  const [jobs, props, runs] = await Promise.all([
    getQueueCounts(),
    pool.query<{ status: string; n: string }>(`SELECT status, count(*)::text AS n FROM strategy_proposals GROUP BY status`),
    pool.query<{ n: string }>(`SELECT count(*)::text AS n FROM backtest_runs`),
  ]);
  const byStatus: Record<string, number> = {};
  for (const r of props.rows) byStatus[r.status] = Number(r.n);
  return {
    queued: jobs.queued,
    running: jobs.running,
    completed: jobs.completed,
    failed: jobs.failed,
    deadLetter: jobs.dead_letter,
    proposed: byStatus.proposed ?? 0,
    backtesting: byStatus.backtesting ?? 0,
    approved: byStatus.approved ?? 0,
    rejected: byStatus.rejected ?? 0,
    active: byStatus.active ?? 0,
    retired: byStatus.retired ?? 0,
    backtestRuns: Number(runs.rows[0]?.n ?? 0),
  };
}

async function newlyApprovedSince(sinceIso: string | null): Promise<{ id: number; name: string; timeframe: string; assetScope: string; metricsJson: unknown; runId: number | null }[]> {
  const res = await pool.query<ApprovedRow>(
    `SELECT p.id, p.name, p.timeframe, p.asset_scope, p.updated_at, b.metrics_json, b.id AS run_id
     FROM strategy_proposals p
     LEFT JOIN LATERAL (
       SELECT id, metrics_json FROM backtest_runs r WHERE r.strategy_proposal_id = p.id ORDER BY r.created_at DESC LIMIT 1
     ) b ON true
     WHERE p.status = 'approved' AND ($1::timestamptz IS NULL OR p.updated_at > $1::timestamptz)
     ORDER BY p.updated_at DESC LIMIT 6`,
    [sinceIso],
  );
  return res.rows.map((r) => ({
    id: r.id,
    name: r.name,
    timeframe: r.timeframe,
    assetScope: r.asset_scope,
    metricsJson: r.metrics_json,
    runId: r.run_id,
  }));
}

function metric(m: unknown, key: string): number {
  if (!m || typeof m !== "object") return 0;
  const v = (m as Record<string, unknown>)[key];
  return typeof v === "number" && isFinite(v) ? v : 0;
}

export function composeSummary(
  counts: Counts,
  config: AgentConfig,
  approved: { id: number; name: string; timeframe: string; metricsJson: unknown }[],
  extraHighSignal: string[] = [],
): CoordinatorSummary {
  const highSignal: string[] = [];
  for (const p of approved) {
    const m = p.metricsJson;
    highSignal.push(`Approved: ${p.name} (${p.timeframe}) — PF ${metric(m, "profitFactor").toFixed(2)}, ${metric(m, "trades")} trades, ${metric(m, "expectancyR").toFixed(2)}R expectancy, awaiting activation.`);
  }
  if (counts.deadLetter > 0) highSignal.push(`${counts.deadLetter} job${counts.deadLetter === 1 ? "" : "s"} in dead letter — inspect the audit log.`);
  highSignal.push(...extraHighSignal);

  const risk = config.riskState;
  const riskLine = risk
    ? risk.standDown
      ? `Risk guard: STAND-DOWN active — ${risk.reasons[0] ?? "hard rule breached"}.`
      : `Risk guard: ${risk.decision}${risk.reasons.length ? ` — ${risk.reasons[0]}` : " — all hard rules clear"}.`
    : "Risk guard: not evaluated yet.";
  const text = [
    `Agents — ${counts.queued} queued, ${counts.running} running, ${counts.completed} completed, ${counts.failed} failed, ${counts.deadLetter} dead-letter.`,
    `Pipeline: ${counts.approved} approved, ${counts.active} active, ${counts.backtesting + counts.proposed} in flight, ${counts.rejected} rejected${counts.retired ? `, ${counts.retired} retired` : ""}.`,
    ...highSignal,
    riskLine,
  ].join(" ");

  const headline = `${counts.approved} approved · ${counts.active} active · ${counts.proposed + counts.backtesting} in flight · risk ${risk?.standDown ? "stand-down" : risk?.decision ?? "n/a"}`;

  return {
    generatedAt: new Date().toISOString(),
    headline,
    text,
    speech: toSpokenText(text),
    highSignal,
    counts,
  };
}

/** Optional automation: promote approved → active only when the human is out of the loop, thresholds are strict, and the guard allows. */
async function autoPromoteApproved(config: AgentConfig, alreadyFlagged: string[]): Promise<string[]> {
  if (!config.autoPromote || config.humanInLoop || config.paused) return [];
  const res = await pool.query<{ id: number; name: string; timeframe: string; asset_scope: string; rules_json: unknown; metrics_json: unknown; run_id: number }>(
    `SELECT p.id, p.name, p.timeframe, p.asset_scope, p.rules_json, b.metrics_json, b.id AS run_id
     FROM strategy_proposals p
     JOIN LATERAL (
       SELECT id, metrics_json, passed FROM backtest_runs r WHERE r.strategy_proposal_id = p.id ORDER BY r.created_at DESC, r.id DESC LIMIT 1
     ) b ON true
     WHERE p.status = 'approved' AND b.passed = true
       AND NOT EXISTS (
         SELECT 1 FROM agent_events e
         WHERE e.agent_role = 'coordinator' AND e.event_type = 'proposal.auto_promote_blocked'
           AND e.entity_type = 'strategy_proposal' AND e.entity_id = p.id
           AND e.created_at > now() - interval '30 minutes'
       )
     ORDER BY p.updated_at DESC LIMIT 2`,
  );
  const promoted: string[] = [];
  for (const row of res.rows) {
    const rules = normalizeRules(row.rules_json);
    const metrics = (row.metrics_json ?? {}) as BacktestMetrics;
    const issues = evaluateGates(metrics, config.autoThresholds, []);
    if (issues.length) {
      await logEvent("coordinator", "proposal.auto_promote_blocked", `Auto-promote held for “${row.name}”: ${issues[0]}`, {
        entityType: "strategy_proposal", entityId: row.id, metadata: { reasons: issues, thresholds: config.autoThresholds, runId: row.run_id },
      });
      continue;
    }
    const guard = await evaluateRiskGuard(config, { intent: "activate_strategy", proposalStatus: "approved", proposalName: row.name, actor: "agent" });
    if (guard.decision === "veto") continue; // evaluateRiskGuard already logged the veto
    await pool.query(`UPDATE strategy_proposals SET status = 'active', updated_at = now() WHERE id = $1 AND status = 'approved'`, [row.id]);
    await logEvent("coordinator", "proposal.auto_promoted", `Auto-promoted “${row.name}” (${row.timeframe}) to active — PF ${metric(row.metrics_json, "profitFactor").toFixed(2)}, ${metric(row.metrics_json, "trades")} trades, guard ${guard.decision}.`, {
      entityType: "strategy_proposal", entityId: row.id,
      metadata: { thresholds: config.autoThresholds, riskDecision: guard.decision, runId: row.run_id, rules: { strategy: rules.strategy } },
    });
    alreadyFlagged.push(`Auto-promoted to active: ${row.name}.`);
    promoted.push(row.name);
  }
  return promoted;
}

export async function runCoordinatorAgent(job: AgentJobRow, configInput?: AgentConfig): Promise<CoordinatorSummary> {
  void job;
  const config = configInput ?? (await getAgentConfig());
  const since = config.summary?.generatedAt ?? null;
  const [counts, approved] = await Promise.all([fetchAgentCounts(), newlyApprovedSince(since)]);
  const extra: string[] = [];
  await autoPromoteApproved(config, extra);
  const freshConfig = extra.length ? await getAgentConfig() : config;
  const freshCounts = extra.length ? await fetchAgentCounts() : counts;
  const summary = composeSummary(freshCounts, freshConfig, extra.length ? [] : approved, extra);
  await updateAgentConfig({ summary, lastTickAt: new Date() });
  await logEvent("coordinator", "coordinator.summary", summary.text, {
    metadata: { highSignal: summary.highSignal, counts: summary.counts, autoPromoted: extra.length > 0, generatedAt: summary.generatedAt },
  });
  return summary;
}

/** Read-only brief used by the voice assistant / status endpoint. */
export async function getAgentBrief(): Promise<{ summary: CoordinatorSummary; config: AgentConfig }> {
  const config = await getAgentConfig();
  if (config.summary) return { summary: config.summary, config };
  const [counts, approved] = await Promise.all([fetchAgentCounts(), newlyApprovedSince(null)]);
  return { summary: composeSummary(counts, config, approved), config };
}
