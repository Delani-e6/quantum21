import { pool } from "@/db";
import { runAgentMigrations } from "./migrate";
import {
  AGENT_CONFIG_DEFAULTS,
  AgentConfig,
  AgentRole,
  CoordinatorSummary,
  CostAssumptions,
  JOB_ROLES,
  JobStatus,
  JobType,
  RegimeSnapshot,
  RiskRules,
  RiskState,
  Thresholds,
} from "./types";

// ---------------------------------------------------------------------------
// Idempotent schema bootstrap (mirrors src/db/schema.ts; safe to run repeatedly).
// ---------------------------------------------------------------------------
const DDL: string[] = [
  `CREATE TABLE IF NOT EXISTS agent_jobs (
    id serial PRIMARY KEY,
    agent_role text NOT NULL,
    job_type text NOT NULL,
    payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    status text NOT NULL DEFAULT 'queued',
    attempts integer NOT NULL DEFAULT 0,
    max_attempts integer NOT NULL DEFAULT 3,
    run_after timestamptz NOT NULL DEFAULT now(),
    locked_by text,
    locked_at timestamptz,
    error_message text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS agent_jobs_claim_idx ON agent_jobs (status, run_after, id)`,
  `CREATE INDEX IF NOT EXISTS agent_jobs_role_idx ON agent_jobs (agent_role, status)`,
  `CREATE INDEX IF NOT EXISTS agent_jobs_type_idx ON agent_jobs (job_type, status, updated_at)`,
  `ALTER TABLE agent_jobs ADD COLUMN IF NOT EXISTS dedupe_key text`,
  `CREATE UNIQUE INDEX IF NOT EXISTS agent_jobs_dedupe_key_unique ON agent_jobs (dedupe_key) WHERE dedupe_key IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS strategy_proposals (
    id serial PRIMARY KEY,
    parent_strategy_id integer,
    name text NOT NULL,
    summary text NOT NULL DEFAULT '',
    asset_scope text NOT NULL DEFAULT 'BTCUSDT',
    timeframe text NOT NULL DEFAULT '5m',
    rules_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    source_urls_json jsonb NOT NULL DEFAULT '[]'::jsonb,
    status text NOT NULL DEFAULT 'proposed',
    fingerprint text NOT NULL DEFAULT '',
    origin text NOT NULL DEFAULT 'research',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS strategy_proposals_status_idx ON strategy_proposals (status, updated_at)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS strategy_proposals_fingerprint_idx ON strategy_proposals (fingerprint)`,
  `ALTER TABLE strategy_proposals ADD COLUMN IF NOT EXISTS fingerprint text NOT NULL DEFAULT ''`,
  `ALTER TABLE strategy_proposals ADD COLUMN IF NOT EXISTS origin text NOT NULL DEFAULT 'research'`,
  `CREATE TABLE IF NOT EXISTS backtest_runs (
    id serial PRIMARY KEY,
    strategy_proposal_id integer NOT NULL,
    dataset_range text NOT NULL DEFAULT '',
    fees_bps double precision NOT NULL DEFAULT 0,
    slippage_bps double precision NOT NULL DEFAULT 0,
    metrics_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    passed boolean NOT NULL DEFAULT false,
    rejection_reasons_json jsonb NOT NULL DEFAULT '[]'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS backtest_runs_proposal_idx ON backtest_runs (strategy_proposal_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS agent_events (
    id serial PRIMARY KEY,
    agent_role text NOT NULL,
    event_type text NOT NULL,
    entity_type text,
    entity_id integer,
    message text NOT NULL DEFAULT '',
    metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS agent_events_created_idx ON agent_events (created_at DESC, id DESC)`,
  `CREATE INDEX IF NOT EXISTS agent_events_entity_idx ON agent_events (entity_type, entity_id)`,
  `CREATE TABLE IF NOT EXISTS agent_config (
    id integer PRIMARY KEY,
    paused boolean NOT NULL DEFAULT false,
    auto_promote boolean NOT NULL DEFAULT false,
    human_in_loop boolean NOT NULL DEFAULT true,
    auto_tick boolean NOT NULL DEFAULT true,
    research_min_interval_sec integer NOT NULL DEFAULT 30,
    thresholds_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    auto_thresholds_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    risk_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    costs_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    research_cursor integer NOT NULL DEFAULT 0,
    last_research_at timestamptz,
    last_tick_at timestamptz,
    risk_state_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    summary_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    regime_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
];

const globalForAgents = globalThis as typeof globalThis & { __talonAgentSchema?: Promise<void> };

export function ensureAgentSchema(): Promise<void> {
  if (!globalForAgents.__talonAgentSchema) {
    globalForAgents.__talonAgentSchema = (async () => {
      for (const stmt of DDL) await pool.query(stmt);
      await pool.query(`INSERT INTO agent_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING`);
      await runAgentMigrations();
    })().catch((err) => {
      globalForAgents.__talonAgentSchema = undefined;
      throw err;
    });
  }
  return globalForAgents.__talonAgentSchema;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
export function asObject(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}
function mergeThresholds(base: Thresholds, raw: unknown): Thresholds {
  const o = asObject(raw);
  const out = { ...base };
  (Object.keys(base) as (keyof Thresholds)[]).forEach((k) => {
    const v = o[k];
    if (typeof v === "number" && isFinite(v)) out[k] = v;
  });
  return out;
}
export function mergeThresholdsWithDefaults(raw: unknown, base: Thresholds = AGENT_CONFIG_DEFAULTS.thresholds): Thresholds {
  return mergeThresholds(base, raw);
}

type ConfigRow = {
  paused: boolean;
  auto_promote: boolean;
  human_in_loop: boolean;
  auto_tick: boolean;
  research_min_interval_sec: number;
  thresholds_json: unknown;
  auto_thresholds_json: unknown;
  risk_json: unknown;
  costs_json: unknown;
  research_cursor: number;
  last_research_at: Date | null;
  last_tick_at: Date | null;
  risk_state_json: unknown;
  summary_json: unknown;
  regime_json: unknown;
};

const ISO = (d: Date | string | null): string | null => {
  if (!d) return null;
  const date = d instanceof Date ? d : new Date(d);
  return isFinite(date.getTime()) ? date.toISOString() : null;
};

export async function getAgentConfig(): Promise<AgentConfig> {
  await ensureAgentSchema();
  const res = await pool.query<ConfigRow>(`SELECT * FROM agent_config WHERE id = 1`);
  const row = res.rows[0];
  if (!row) return { ...AGENT_CONFIG_DEFAULTS };
  const risk = asObject(row.risk_json);
  const costs = asObject(row.costs_json);
  const riskState = asObject(row.risk_state_json);
  const summary = asObject(row.summary_json);
  const regime = asObject(row.regime_json);
  return {
    paused: row.paused,
    autoPromote: row.auto_promote,
    humanInLoop: row.human_in_loop,
    autoTick: row.auto_tick,
    researchMinIntervalSec: row.research_min_interval_sec,
    thresholds: mergeThresholds(AGENT_CONFIG_DEFAULTS.thresholds, row.thresholds_json),
    autoThresholds: mergeThresholds(AGENT_CONFIG_DEFAULTS.autoThresholds, row.auto_thresholds_json),
    risk: {
      ...AGENT_CONFIG_DEFAULTS.risk,
      ...Object.fromEntries(Object.entries(risk).filter(([, v]) => typeof v === "number" || typeof v === "boolean")),
    } as RiskRules,
    costs: {
      ...AGENT_CONFIG_DEFAULTS.costs,
      ...Object.fromEntries(Object.entries(costs).filter(([, v]) => typeof v === "number" && isFinite(v))),
    } as CostAssumptions,
    researchCursor: row.research_cursor ?? 0,
    lastResearchAt: ISO(row.last_research_at),
    lastTickAt: ISO(row.last_tick_at),
    riskState: Object.keys(riskState).length ? (riskState as unknown as RiskState) : null,
    summary: Object.keys(summary).length ? (summary as unknown as CoordinatorSummary) : null,
    regime: Object.keys(regime).length ? (regime as unknown as RegimeSnapshot) : null,
  };
}

export type AgentConfigPatch = Partial<
  Pick<AgentConfig, "paused" | "autoPromote" | "humanInLoop" | "autoTick" | "researchMinIntervalSec" | "researchCursor">
> & {
  thresholds?: Partial<Thresholds>;
  autoThresholds?: Partial<Thresholds>;
  risk?: Partial<RiskRules>;
  costs?: Partial<CostAssumptions>;
  lastResearchAt?: Date | null;
  lastTickAt?: Date | null;
  riskState?: RiskState | null;
  summary?: CoordinatorSummary | null;
  regime?: RegimeSnapshot | null;
};

export async function updateAgentConfig(patch: AgentConfigPatch): Promise<AgentConfig> {
  const current = await getAgentConfig();
  const sets: string[] = [];
  const params: unknown[] = [];
  const push = (column: string, value: unknown) => {
    params.push(value);
    sets.push(`${column} = $${params.length}`);
  };
  if (patch.paused !== undefined) push("paused", patch.paused);
  if (patch.autoPromote !== undefined) push("auto_promote", patch.autoPromote);
  if (patch.humanInLoop !== undefined) push("human_in_loop", patch.humanInLoop);
  if (patch.autoTick !== undefined) push("auto_tick", patch.autoTick);
  if (patch.researchMinIntervalSec !== undefined) push("research_min_interval_sec", patch.researchMinIntervalSec);
  if (patch.researchCursor !== undefined) push("research_cursor", patch.researchCursor);
  if (patch.thresholds) push("thresholds_json", JSON.stringify({ ...current.thresholds, ...patch.thresholds }));
  if (patch.autoThresholds) push("auto_thresholds_json", JSON.stringify({ ...current.autoThresholds, ...patch.autoThresholds }));
  if (patch.risk) push("risk_json", JSON.stringify({ ...current.risk, ...patch.risk }));
  if (patch.costs) push("costs_json", JSON.stringify({ ...current.costs, ...patch.costs }));
  if (patch.lastResearchAt !== undefined) push("last_research_at", patch.lastResearchAt);
  if (patch.lastTickAt !== undefined) push("last_tick_at", patch.lastTickAt);
  if (patch.riskState !== undefined) push("risk_state_json", JSON.stringify(patch.riskState ?? {}));
  if (patch.summary !== undefined) push("summary_json", JSON.stringify(patch.summary ?? {}));
  if (patch.regime !== undefined) push("regime_json", JSON.stringify(patch.regime ?? {}));
  if (!sets.length) return current;
  sets.push(`updated_at = now()`);
  const res = await pool.query(`UPDATE agent_config SET ${sets.join(", ")} WHERE id = 1`, params);
  void res;
  return getAgentConfig();
}

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------
export async function logEvent(
  agentRole: AgentRole,
  eventType: string,
  message: string,
  opts: { entityType?: string; entityId?: number | null; metadata?: Record<string, unknown> } = {},
): Promise<void> {
  try {
    await ensureAgentSchema();
    await pool.query(
      `INSERT INTO agent_events (agent_role, event_type, entity_type, entity_id, message, metadata_json)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [agentRole, eventType, opts.entityType ?? null, opts.entityId ?? null, message.slice(0, 2000), JSON.stringify(opts.metadata ?? {})],
    );
  } catch (err) {
    // Observability must never take the pipeline down.
    console.warn("[agents] failed to write event", eventType, err instanceof Error ? err.message : err);
  }
}

// ---------------------------------------------------------------------------
// Queue primitives
// ---------------------------------------------------------------------------
export class PermanentJobError extends Error {
  readonly permanent = true;
  constructor(message: string) {
    super(message);
    this.name = "PermanentJobError";
  }
}
export class TransientJobError extends Error {
  readonly permanent = false;
  constructor(message: string) {
    super(message);
    this.name = "TransientJobError";
  }
}

export type AgentJobRow = {
  id: number;
  agent_role: AgentRole;
  job_type: JobType | string;
  payload_json: Record<string, unknown>;
  status: JobStatus;
  attempts: number;
  max_attempts: number;
  run_after: string;
  locked_by: string | null;
  locked_at: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
};

const JOB_COLUMNS = `id, agent_role, job_type, payload_json, status, attempts, max_attempts, run_after, locked_by, locked_at, error_message, created_at, updated_at`;

export async function enqueueJob(input: {
  type: JobType;
  payload?: Record<string, unknown>;
  maxAttempts?: number;
  runAfter?: Date;
  role?: AgentRole;
  dedupeKey?: string;
}): Promise<AgentJobRow> {
  await ensureAgentSchema();
  const role = input.role ?? JOB_ROLES[input.type] ?? "coordinator";
  const dedupeKey = input.dedupeKey?.slice(0, 240) ?? null;
  const res = await pool.query<AgentJobRow>(
    `INSERT INTO agent_jobs (agent_role, job_type, payload_json, max_attempts, run_after, dedupe_key)
     VALUES ($1, $2, $3::jsonb, $4, $5, $6)
     ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL
     DO UPDATE SET dedupe_key = EXCLUDED.dedupe_key
     RETURNING ${JOB_COLUMNS}`,
    [role, input.type, JSON.stringify(input.payload ?? {}), input.maxAttempts ?? 3, input.runAfter ?? new Date(), dedupeKey],
  );
  return res.rows[0];
}

/** Atomic claim: one worker per row, no double processing. */
export async function claimNextJob(workerId: string): Promise<AgentJobRow | null> {
  await ensureAgentSchema();
  const res = await pool.query<AgentJobRow>(
    `WITH next AS (
       SELECT id FROM agent_jobs
       WHERE status = 'queued' AND run_after <= now()
       ORDER BY run_after ASC, id ASC
       FOR UPDATE SKIP LOCKED
       LIMIT 1
     )
     UPDATE agent_jobs j
     SET status = 'running', locked_by = $1, locked_at = now(), attempts = j.attempts + 1, updated_at = now()
     FROM next WHERE j.id = next.id
     RETURNING ${JOB_COLUMNS.split(", ").map((c) => `j.${c}`).join(", ")}`,
    [workerId],
  );
  return res.rows[0] ?? null;
}

export async function markJobCompleted(jobId: number, workerId: string, note?: string): Promise<boolean> {
  const res = await pool.query(
    `UPDATE agent_jobs
     SET status = 'completed', locked_by = NULL, locked_at = NULL, error_message = $3, dedupe_key = NULL, updated_at = now()
     WHERE id = $1 AND locked_by = $2 AND status = 'running'`,
    [jobId, workerId, note ? note.slice(0, 500) : null],
  );
  return (res.rowCount ?? 0) > 0;
}

/** Schedules a retry with exponential backoff, or dead-letters once attempts are spent. */
export async function markJobFailed(
  jobId: number,
  workerId: string,
  errorMessage: string,
  opts: { permanent?: boolean } = {},
): Promise<{ status: JobStatus; attempts: number; maxAttempts: number; runAfter: string | null } | null> {
  const cur = await pool.query<{ attempts: number; max_attempts: number }>(
    `SELECT attempts, max_attempts FROM agent_jobs WHERE id = $1 AND locked_by = $2 AND status = 'running'`,
    [jobId, workerId],
  );
  const row = cur.rows[0];
  if (!row) return null;
  const permanent = !!opts.permanent;
  const exhausted = permanent || row.attempts >= row.max_attempts;
  const backoffSec = Math.min(300, Math.pow(2, Math.max(0, row.attempts)) * 2);
  const res = await pool.query<{ status: JobStatus; run_after: string }>(
    exhausted
      ? `UPDATE agent_jobs
         SET status = 'dead_letter', locked_by = NULL, locked_at = NULL, error_message = $3, dedupe_key = NULL, updated_at = now()
         WHERE id = $1 AND locked_by = $2 AND status = 'running' RETURNING status, run_after`
      : `UPDATE agent_jobs
         SET status = 'queued', locked_by = NULL, locked_at = NULL, error_message = $3,
             run_after = now() + ($4 || ' seconds')::interval, updated_at = now()
         WHERE id = $1 AND locked_by = $2 AND status = 'running' RETURNING status, run_after`,
    exhausted ? [jobId, workerId, errorMessage.slice(0, 600)] : [jobId, workerId, errorMessage.slice(0, 600), String(backoffSec)],
  );
  if (!res.rows[0]) return null;
  return { status: res.rows[0].status, attempts: row.attempts, maxAttempts: row.max_attempts, runAfter: exhausted ? null : ISO(res.rows[0].run_after) };
}

/** Releases a job back to the queue without spending an attempt (used for rate limiting). */
export async function releaseJobForLater(jobId: number, workerId: string, delaySec: number, note: string): Promise<boolean> {
  const res = await pool.query(
    `UPDATE agent_jobs
     SET status = 'queued', attempts = GREATEST(attempts - 1, 0), locked_by = NULL, locked_at = NULL,
         run_after = now() + ($3 || ' seconds')::interval, error_message = $4, updated_at = now()
     WHERE id = $1 AND locked_by = $2 AND status = 'running'`,
    [jobId, workerId, String(Math.max(1, Math.round(delaySec))), note.slice(0, 500)],
  );
  return (res.rowCount ?? 0) > 0;
}

/** A crashed worker must not strand a job in `running` forever. */
export async function reclaimStaleJobs(staleAfterSec: number, workerId: string): Promise<number> {
  await ensureAgentSchema();
  const res = await pool.query<{ id: number; status: JobStatus }>(
    `UPDATE agent_jobs
     SET status = CASE WHEN attempts >= max_attempts THEN 'dead_letter' ELSE 'queued' END,
         dedupe_key = CASE WHEN attempts >= max_attempts THEN NULL ELSE dedupe_key END,
         run_after = now(), locked_by = NULL, locked_at = NULL,
         error_message = COALESCE(error_message, '') || ' [reclaimed stale lock]', updated_at = now()
     WHERE status = 'running' AND locked_at < now() - ($1 || ' seconds')::interval
     RETURNING id, status`,
    [String(staleAfterSec)],
  );
  for (const row of res.rows) {
    await logEvent("coordinator", row.status === "dead_letter" ? "job.dead_lettered" : "job.retry_scheduled",
      `Stale lock on job #${row.id} reclaimed by ${workerId} → ${row.status}`,
      { entityType: "agent_job", entityId: row.id, metadata: { reason: "stale_lock", newStatus: row.status } });
  }
  return res.rows.length;
}

export async function getJobById(id: number): Promise<AgentJobRow | null> {
  const res = await pool.query<AgentJobRow>(`SELECT ${JOB_COLUMNS} FROM agent_jobs WHERE id = $1`, [id]);
  return res.rows[0] ?? null;
}

export async function getQueueCounts(): Promise<Record<JobStatus, number>> {
  await ensureAgentSchema();
  const res = await pool.query<{ status: JobStatus; count: string }>(`SELECT status, count(*)::text AS count FROM agent_jobs GROUP BY status`);
  const out: Record<JobStatus, number> = { queued: 0, running: 0, completed: 0, failed: 0, dead_letter: 0 };
  for (const row of res.rows) out[row.status] = Number(row.count);
  return out;
}

/**
 * Keeps the pipeline alive without manual intervention: ensures one pending job
 * of each recurring role exists, respecting per-type cadence intervals.
 */
export async function ensureCadenceJobs(config: AgentConfig): Promise<JobType[]> {
  const cadence: { type: JobType; intervalSec: number; payload?: Record<string, unknown> }[] = [
    { type: "research.scan", intervalSec: Math.max(10, config.researchMinIntervalSec) },
    { type: "market_regime.scan", intervalSec: 180 },
    { type: "risk_guard.evaluate", intervalSec: 90 },
    { type: "coordinator.summarize", intervalSec: 120 },
  ];
  const created: JobType[] = [];
  for (const c of cadence) {
    const last = await pool.query<{ last_at: Date | null }>(
      `SELECT GREATEST(
          COALESCE((SELECT max(updated_at) FROM agent_jobs WHERE job_type = $1 AND status = 'completed'), to_timestamp(0)),
          COALESCE((SELECT max(updated_at) FROM agent_jobs WHERE job_type = $1 AND status IN ('queued','running')), to_timestamp(0))
        ) AS last_at`,
      [c.type],
    );
    const pending = await pool.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM agent_jobs WHERE job_type = $1 AND status IN ('queued','running')`,
      [c.type],
    );
    if (Number(pending.rows[0]?.n ?? "0") > 0) continue;
    const lastAt = last.rows[0]?.last_at ? new Date(last.rows[0].last_at).getTime() : 0;
    if (Date.now() - lastAt < c.intervalSec * 1000) continue;
    await enqueueJob({ type: c.type, payload: c.payload ?? {} });
    created.push(c.type);
  }
  return created;
}

// Expose a small helper for the tests/verification script.
export function describeConfigForLog(c: AgentConfig) {
  return {
    paused: c.paused,
    autoPromote: c.autoPromote,
    humanInLoop: c.humanInLoop,
    thresholds: c.thresholds,
    autoThresholds: c.autoThresholds,
    costs: c.costs,
    risk: c.risk,
  };
}
