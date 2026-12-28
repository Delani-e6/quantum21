import { pool } from "@/db";

/**
 * Idempotent learning / post-mortem migration. Safe to execute on every app boot.
 * Category & state checks are enforced in PostgreSQL, and dedupe keys make
 * source-triggered learning jobs idempotent across workers.
 */
const DDL = [
  `ALTER TABLE agent_jobs ADD COLUMN IF NOT EXISTS dedupe_key text`,
  `CREATE UNIQUE INDEX IF NOT EXISTS agent_jobs_dedupe_key_unique ON agent_jobs (dedupe_key) WHERE dedupe_key IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS agent_lessons (
    id serial PRIMARY KEY,
    category text NOT NULL CHECK (category IN ('crypto','deriv','forex','indices_metals')),
    symbol text NOT NULL,
    timeframe text NOT NULL DEFAULT '5m',
    regime_tag text NOT NULL DEFAULT 'unknown',
    feed_source text NOT NULL DEFAULT 'SIM' CHECK (feed_source IN ('BINANCE','DERIV','YAHOO','SIM')),
    source_type text NOT NULL CHECK (source_type IN ('trade_loss','backtest_reject','risk_veto','oos_decay','dead_letter')),
    failure_code text NOT NULL DEFAULT 'other' CHECK (failure_code IN ('spread_drag','spike_stopout','regime_mismatch','proxy_flow_divergence','overfit_fragility','thin_session','other')),
    root_cause text NOT NULL DEFAULT '',
    rule_adjustment text NOT NULL DEFAULT '',
    confidence double precision NOT NULL DEFAULT 0,
    sample_count integer NOT NULL DEFAULT 1,
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','superseded','verified')),
    dedupe_key text NOT NULL UNIQUE,
    evidence_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    related_entity_type text,
    related_entity_id integer,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS agent_lessons_filter_idx ON agent_lessons (status, category, failure_code, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS agent_lessons_symbol_idx ON agent_lessons (symbol, timeframe, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS agent_lessons_source_idx ON agent_lessons (source_type, related_entity_type, related_entity_id)`,
  `CREATE TABLE IF NOT EXISTS agent_weight_ledger (
    id serial PRIMARY KEY,
    category text NOT NULL CHECK (category IN ('crypto','deriv','forex','indices_metals')),
    symbol text NOT NULL DEFAULT '*',
    regime_tag text NOT NULL DEFAULT 'any',
    component text NOT NULL,
    adjustment_pct double precision NOT NULL DEFAULT 0 CHECK (adjustment_pct >= -15 AND adjustment_pct <= 15),
    sample_count integer NOT NULL DEFAULT 0,
    applied boolean NOT NULL DEFAULT false,
    status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','applied','decayed','reverted')),
    last_oos_delta double precision,
    reason text NOT NULL DEFAULT '',
    source_lesson_id integer,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (category, symbol, regime_tag, component)
  )`,
  `CREATE INDEX IF NOT EXISTS agent_weight_ledger_status_idx ON agent_weight_ledger (status, category, updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS agent_learning_cooldowns (
    id serial PRIMARY KEY,
    cooldown_key text NOT NULL UNIQUE,
    category text NOT NULL CHECK (category IN ('crypto','deriv','forex','indices_metals')),
    symbol text NOT NULL DEFAULT '*',
    reason text NOT NULL,
    source_type text NOT NULL,
    source_lesson_id integer,
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','expired','cleared')),
    starts_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS agent_learning_cooldowns_active_idx ON agent_learning_cooldowns (status, expires_at, category, symbol)`,
  `CREATE TABLE IF NOT EXISTS agent_schema_migrations (
    version text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`,
  `INSERT INTO agent_schema_migrations (version) VALUES ('2026-12-learning-v1') ON CONFLICT (version) DO NOTHING`,
] as const;

let migrationPromise: Promise<void> | null = null;

export async function runAgentMigrations(): Promise<void> {
  if (!migrationPromise) {
    migrationPromise = (async () => {
      for (const stmt of DDL) await pool.query(stmt);
    })().catch((err) => {
      migrationPromise = null;
      throw err;
    });
  }
  return migrationPromise;
}
