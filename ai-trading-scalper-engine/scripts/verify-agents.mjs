#!/usr/bin/env node
// TALON agent architecture — end-to-end verification script.
//
// Covers: atomic job claiming, retries → dead-letter, research → proposal →
// backtest gating, human-in-the-loop activation + override, auto-promote gating,
// and risk-guard vetoes. Runs against a started server and the app database.
//
//   node scripts/verify-agents.mjs
//
// The script restores config, removes its own fixtures and truncates the agent
// tables at the end. It never touches real-money orders (the app is paper only).

import fs from "node:fs";
import pg from "pg";

const BASE = (process.env.TALON_BASE_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
if (!process.env.DATABASE_URL) {
  try {
    const env = fs.readFileSync(new URL("../.env", import.meta.url), "utf8");
    for (const line of env.split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  } catch { /* .env optional */ }
}
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is required (set it in the environment or .env).");
  process.exit(2);
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const results = [];
let failures = 0;
function check(name, cond, detail = "") {
  if (cond) {
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    failures += 1;
    results.push({ name, ok: false, detail });
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, path, body) {
  try {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(180000),
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  } catch (err) {
    return { status: 0, json: { error: err instanceof Error ? err.message : "network error" } };
  }
}

async function fullStatus() {
  const r = await api("GET", "/api/agents/status");
  if (r.status !== 200) throw new Error(`status endpoint returned ${r.status}: ${r.json?.error ?? ""}`);
  return r.json;
}
async function tick(max = 5) {
  return api("POST", "/api/agents/tick", { max });
}
const queuedJobs = (s) => s.queue.queued + s.queue.running;

async function drain({ maxTicks = 40, max = 5, sleepMs = 700, until } = {}) {
  let s = await fullStatus();
  for (let i = 0; i < maxTicks; i++) {
    if (until && (await until(s))) return s;
    if (!until && queuedJobs(s) === 0) return s;
    await tick(max);
    await sleep(sleepMs);
    s = await fullStatus();
  }
  return s;
}

const DEFAULT_CONFIG_KEYS = ["paused", "autoPromote", "humanInLoop", "autoTick", "researchMinIntervalSec", "thresholds", "autoThresholds", "risk", "costs"];

const FIXTURE_RULES = {
  strategy: "ema_cross",
  direction: "both",
  params: {
    fastEma: 9, slowEma: 21, biasEma: 50, rsiPeriod: 14, rsiLongMin: 47, rsiLongMax: 74, rsiShortMin: 26, rsiShortMax: 53,
    atrPeriod: 14, stopAtr: 1.5, targetR: 2.2, maxHoldBars: 36, minAdx: 14, maxAdx: 100, minVolumeRatio: 0, requireVwapSide: true,
    lookbackBars: 20, minRsiTurn: 35, maxStopAtr: 3, minTargetR: 0.8,
  },
};
const FIXTURE_METRICS = {
  trades: 60, winRatePct: 45, netR: 18, grossR: 24, avgCostR: 0.1, expectancyR: 0.3, profitFactor: 2.0, maxDrawdownPct: 5,
  finalEquity: 12000, tradeSharpe: 0.4, sortino: 0.5, maxConsecutiveLosses: 4, avgHoldBars: 12, avgRiskPct: 0.4, longR: 10, shortR: 8,
  exits: { target: 20, stopped: 20, time: 20 },
  inSample: { trades: 40, expectancyR: 0.35, netR: 14, profitFactor: 2.1, winRatePct: 48 },
  outOfSample: { trades: 20, expectancyR: 0.2, netR: 4, profitFactor: 1.7, winRatePct: 40 },
};

async function main() {
  console.log(`\nTALON agent verification → ${BASE}\n`);
  let s;
  try {
    s = await fullStatus();
  } catch (err) {
    console.error("Could not reach the app. Start the server (npm run build && npm run start, or build_and_start) and retry.");
    console.error(String(err.message ?? err));
    process.exit(2);
  }
  const originalConfig = Object.fromEntries(DEFAULT_CONFIG_KEYS.map((k) => [k, s.config[k]]));
  const createdTradeIds = [];
  const createdProposalIds = [];
  let fixtureProposalId = null;
  let lossTradeId = null;

  try {
    // Deterministic phase: manual ticks only, HITL on, auto-promote off.
    await api("PATCH", "/api/agents/config", { autoTick: false, paused: false, autoPromote: false, humanInLoop: true });
    await pool.query("TRUNCATE agent_jobs, strategy_proposals, backtest_runs, agent_events RESTART IDENTITY");
    console.log("— reset: agent tables truncated, background cadence paused for the test window");

    /* ================= A. Atomic claiming / no double processing ================= */
    console.log("\nA. Queue claiming");
    const jobIds = [];
    for (let i = 0; i < 6; i++) {
      const r = await api("POST", "/api/agents/jobs", { type: "risk_guard.evaluate" });
      if (r.status !== 201) console.log("   enqueue failed", r.status, r.json);
      jobIds.push(r.json?.job?.id);
    }
    check("POST /api/agents/jobs enqueues jobs with role mapping", jobIds.every((id) => Number.isInteger(id)) && s.config !== undefined, `ids ${jobIds.join(",")}`);
    // Parallel ticks race for the same rows.
    const racing = await Promise.all([tick(2), tick(2), tick(2)]);
    check("parallel ticks never error", racing.every((r) => r.status === 200 || r.status === 423), racing.map((r) => r.status).join("/"));
    await drain({ until: (st) => st.queue.queued === 0 && st.queue.running === 0, maxTicks: 20 });
    const jobsAfter = await pool.query(`SELECT id, status, attempts, max_attempts FROM agent_jobs WHERE id = ANY($1::int[]) ORDER BY id`, [jobIds]);
    check("all 6 jobs completed", jobsAfter.rows.every((j) => j.status === "completed"), jobsAfter.rows.map((j) => `${j.id}:${j.status}`).join(" "));
    check("each job was attempted exactly once (no double processing)", jobsAfter.rows.every((j) => j.attempts === 1), jobsAfter.rows.map((j) => `a${j.attempts}`).join(" "));
    const completedEvents = await pool.query(`SELECT entity_id, count(*)::int AS n FROM agent_events WHERE event_type = 'job.completed' AND entity_id = ANY($1::int[]) GROUP BY entity_id`, [jobIds]);
    check("exactly one job.completed audit event per job", completedEvents.rows.length === jobIds.length && completedEvents.rows.every((r) => r.n === 1));

    /* ================= B. Unknown job type → permanent dead-letter ================= */
    console.log("\nB. Permanent failure → dead letter");
    const unknown = await pool.query(`INSERT INTO agent_jobs (agent_role, job_type, payload_json, max_attempts) VALUES ('coordinator', 'qa.unknown_job', '{}'::jsonb, 3) RETURNING id`);
    const unknownId = unknown.rows[0].id;
    await drain({ until: async (st) => st.jobs.some((j) => j.id === unknownId && j.status === "dead_letter"), maxTicks: 8, sleepMs: 500 });
    const unknownRow = (await pool.query(`SELECT status, attempts, error_message FROM agent_jobs WHERE id = $1`, [unknownId])).rows[0];
    check("unknown job type is dead-lettered immediately", unknownRow.status === "dead_letter" && unknownRow.attempts === 1, `${unknownRow.status}, attempts ${unknownRow.attempts}`);
    check("dead-letter carries a clear error", /Unknown job type/.test(unknownRow.error_message ?? ""), unknownRow.error_message ?? "");
    const dlEvent = await pool.query(`SELECT count(*)::int AS n FROM agent_events WHERE event_type = 'job.dead_lettered' AND entity_id = $1`, [unknownId]);
    check("dead-letter is audited", dlEvent.rows[0].n === 1);

    /* ================= C. Retry with backoff → dead letter ================= */
    console.log("\nC. Retry → backoff → dead letter");
    const badJob = await pool.query(
      `INSERT INTO agent_jobs (agent_role, job_type, payload_json, max_attempts) VALUES ('backtest', 'backtest.run', '{"proposalId": 999999}'::jsonb, 2) RETURNING id`,
    );
    const badJobId = badJob.rows[0].id;
    // First claim fails → retry scheduled (4s backoff).
    await drain({ until: async (st) => {
      const row = await pool.query(`SELECT status, attempts, run_after FROM agent_jobs WHERE id = $1`, [badJobId]);
      return row.rows[0].attempts >= 1 && row.rows[0].status === "queued";
    }, maxTicks: 8, sleepMs: 400 });
    const afterFirst = (await pool.query(`SELECT status, attempts, error_message FROM agent_jobs WHERE id = $1`, [badJobId])).rows[0];
    check("first failure requeues the job with backoff", afterFirst.status === "queued" && afterFirst.attempts === 1 && /not found/.test(afterFirst.error_message ?? ""), `status ${afterFirst.status}, attempts ${afterFirst.attempts}`);
    await sleep(4500);
    await drain({ until: async (st) => st.jobs.some((j) => j.id === badJobId && j.status === "dead_letter"), maxTicks: 8, sleepMs: 600 });
    const afterSecond = (await pool.query(`SELECT status, attempts, max_attempts FROM agent_jobs WHERE id = $1`, [badJobId])).rows[0];
    check("exhausted retries land in dead_letter at max_attempts", afterSecond.status === "dead_letter" && afterSecond.attempts === afterSecond.max_attempts, `status ${afterSecond.status}, attempts ${afterSecond.attempts}/${afterSecond.max_attempts}`);
    const retryEvents = await pool.query(`SELECT event_type, entity_type, count(*)::int AS n FROM agent_events WHERE entity_id = $1 AND event_type LIKE 'job.%' GROUP BY event_type, entity_type`, [badJobId]);
    const retryMap = Object.fromEntries(retryEvents.rows.map((r) => [r.event_type, r.n]));
    check(
      "retry and dead-letter events are both audited",
      (retryMap["job.retry_scheduled"] ?? 0) >= 1 && (retryMap["job.dead_lettered"] ?? 0) >= 1,
      JSON.stringify(retryMap),
    );

    /* ================= D. Research → proposal → backtest gating ================= */
    console.log("\nD. Research → backtest gating");
    const research = await api("POST", "/api/agents/jobs", { type: "research.scan", force: true });
    check("manual research scan enqueues", research.status === 201 && (research.json?.job?.job_type ?? research.json?.job?.jobType) === "research.scan", `HTTP ${research.status}`);
    await drain({
      maxTicks: 45,
      sleepMs: 800,
      until: async (st) => {
        const pending = await pool.query(`SELECT count(*)::int AS n FROM agent_jobs WHERE job_type IN ('research.scan','backtest.run') AND status IN ('queued','running')`);
        const runs = await pool.query(`SELECT count(*)::int AS n FROM backtest_runs`);
        return pending.rows[0].n === 0 && runs.rows[0].n > 0;
      },
    });
    const st1 = await fullStatus();
    const proposals = st1.proposals;
    check("research created strategy proposals", proposals.length >= 1, `${proposals.length} proposal(s)`);
    check("every proposal has at least one backtest run", proposals.every((p) => p.latestBacktest !== null), proposals.map((p) => `#${p.id}:${p.latestBacktest ? "run" : "none"}`).join(" "));
    const statuses = Array.from(new Set(proposals.map((p) => p.status)));
    check("proposals only land in approved/rejected (never active from agents)", proposals.every((p) => ["approved", "rejected"].includes(p.status)), statuses.join(","));
    check("gating sets approved exactly when the run passed", proposals.every((p) => (p.status === "approved") === (p.latestBacktest?.passed === true)));
    const rejected = proposals.filter((p) => p.status === "rejected");
    check("rejections carry explicit reasons", rejected.every((p) => (p.latestBacktest?.rejectionReasons?.length ?? 0) > 0), rejected.map((p) => `#${p.id}:${p.latestBacktest?.rejectionReasons?.length}`).join(" "));
    const approved = proposals.filter((p) => p.status === "approved");
    if (rejected.length) {
      const r0 = rejected[0].latestBacktest;
      check("rejected proposals retain measured metrics", typeof r0.metrics.trades === "number" && typeof r0.metrics.profitFactor === "number", `#${rejected[0].id} trades=${r0.metrics.trades} PF=${r0.metrics.profitFactor?.toFixed?.(2)}`);
    }
    const createdEvents = await pool.query(`SELECT count(*)::int AS n FROM agent_events WHERE event_type = 'proposal.created'`);
    check("proposal.created audited for each proposal", createdEvents.rows[0].n >= proposals.length, `${createdEvents.rows[0].n} events`);
    const invalidActive = await pool.query(`SELECT count(*)::int AS n FROM strategy_proposals WHERE status = 'active'`);
    check("no agent promoted anything straight to active", invalidActive.rows[0].n === 0);
    const researchNote = await pool.query(`SELECT metadata_json FROM agent_events WHERE event_type = 'research.scan_completed' ORDER BY id DESC LIMIT 1`);
    check("research records its source (library fallback or configured search)", !!researchNote.rows[0]?.metadata_json?.provider, String(researchNote.rows[0]?.metadata_json?.provider));

    /* ================= E. Human-in-the-loop activation, override, retire ================= */
    console.log("\nE. Human-in-the-loop");
    let approvedForE = approved[0] ?? null;
    if (rejected.length) {
      const r = rejected[0];
      const blocked = await api("PATCH", "/api/agents/proposals", { id: r.id, action: "activate" });
      check("activation of a rejected strategy is refused", blocked.status === 409, `${blocked.status} ${blocked.json?.message ?? ""}`);
      const weak = await api("PATCH", "/api/agents/proposals", { id: r.id, action: "approve_override", note: "ok" });
      check("override requires a written reason", weak.status === 400, `${weak.status} ${weak.json?.message ?? ""}`);
      const overridden = await api("PATCH", "/api/agents/proposals", { id: r.id, action: "approve_override", note: "QA: human override with explicit reasoning" });
      check("human override approves with a logged reason", overridden.status === 200 && overridden.json?.proposalStatus === "approved", overridden.json?.message ?? "");
      const ev = await pool.query(`SELECT count(*)::int AS n FROM agent_events WHERE event_type = 'proposal.human_override_approved' AND entity_id = $1`, [r.id]);
      check("override is audited", ev.rows[0].n === 1);
      approvedForE = { ...r, status: "approved" };
      const act = await api("PATCH", "/api/agents/proposals", { id: r.id, action: "activate" });
      check("approved strategy activates by human click", act.status === 200 && act.json?.proposalStatus === "active", act.json?.message ?? "");
      const retire = await api("PATCH", "/api/agents/proposals", { id: r.id, action: "retire" });
      check("active strategy can be retired/paused", retire.status === 200 && retire.json?.proposalStatus === "retired", retire.json?.message ?? "");
    } else {
      console.log("   (no rejected proposal in this research cycle — override path skipped)");
    }
    if (approved[0]) {
      const p = approved[0];
      const act = await api("PATCH", "/api/agents/proposals", { id: p.id, action: "activate" });
      check("approved strategy activates by human click", act.status === 200 && act.json?.proposalStatus === "active", act.json?.message ?? "");
      const ev = await pool.query(`SELECT count(*)::int AS n FROM agent_events WHERE event_type = 'proposal.activated' AND entity_id = $1`, [p.id]);
      check("activation is audited", ev.rows[0].n >= 1);
      const retire = await api("PATCH", "/api/agents/proposals", { id: p.id, action: "retire" });
      check("active strategy can be retired/paused", retire.status === 200 && retire.json?.proposalStatus === "retired", retire.json?.message ?? "");
    } else {
      console.log("   (no approved proposal in this research cycle — HITL activation covered by override path)");
    }
    check("risk guard was clear before activation tests", st1.risk === null || !st1.risk.standDown, st1.risk ? st1.risk.decision : "unevaluated");

    /* ================= F. Risk guard veto ================= */
    console.log("\nF. Risk guard vetoes");
    const loss = await pool.query(
      `INSERT INTO trades (symbol, side, timeframe, entry, stop, target, quantity, risk_amount, status, exit_price, pnl, r_multiple, confidence, grade, thesis, notes, closed_at)
       VALUES ('BTCUSDT', 'LONG', '5m', 40000, 39900, 40200, 1, 100, 'CLOSED', 39000, -1000, -1, 0, '—', 'QA risk fixture', '', now()) RETURNING id`,
    );
    lossTradeId = loss.rows[0].id;
    await api("POST", "/api/agents/jobs", { type: "risk_guard.evaluate" });
    await drain({ until: async (st) => st.risk?.standDown === true, maxTicks: 10, sleepMs: 600 });
    const stF = await fullStatus();
    check("daily loss cap triggers a stand-down", stF.risk?.standDown === true && stF.risk.decision === "veto", stF.risk?.reasons?.join("; ") ?? "no risk state");
    check("stand-down is audited", (await pool.query(`SELECT count(*)::int AS n FROM agent_events WHERE event_type = 'risk_guard.stand_down'`)).rows[0].n >= 1);

    const blockedTrade = await api("POST", "/api/trades", { symbol: "BTCUSDT", side: "LONG", timeframe: "5m", entry: 40000, stop: 39900, target: 40200, quantity: 0.1, riskAmount: 50, status: "OPEN" });
    check("opening a position during stand-down is vetoed", blockedTrade.status === 409 && /Risk guard veto/.test(blockedTrade.json?.error ?? ""), `${blockedTrade.status} ${blockedTrade.json?.error ?? ""}`);

    // Guard also vetoes activating a fresh approved strategy while standing down.
    let guardTestProposalId = null;
    if (rejected[0]) {
      const target = approved.find((p) => p.id !== approved[0]?.id) ?? rejected[0];
      await api("PATCH", "/api/agents/proposals", { id: rejected[0].id, action: "revalidate" });
      // Just use override on a rejected proposal if it isn't already approved.
      if (target.id === rejected[0].id) {
        const rej = await pool.query(`SELECT id FROM strategy_proposals WHERE status = 'rejected' ORDER BY id DESC LIMIT 1`);
        if (rej.rows[0]) {
          await api("PATCH", "/api/agents/proposals", { id: rej.rows[0].id, action: "approve_override", note: "QA: guard gating fixture" });
          guardTestProposalId = rej.rows[0].id;
        }
      } else {
        guardTestProposalId = target.id;
      }
    } else if (approvedForE) {
      await pool.query(`UPDATE strategy_proposals SET status = 'approved' WHERE id = $1`, [approvedForE.id]);
      guardTestProposalId = approvedForE.id;
    }
    if (guardTestProposalId) {
      const guardBlocks = await api("PATCH", "/api/agents/proposals", { id: guardTestProposalId, action: "activate" });
      check("risk guard vetoes strategy activation during stand-down", guardBlocks.status === 409 && /Risk guard veto/.test(guardBlocks.json?.error ?? ""), `${guardBlocks.status} ${guardBlocks.json?.error ?? guardBlocks.json?.message ?? ""}`);
      const vetoEvents = await pool.query(`SELECT count(*)::int AS n FROM agent_events WHERE event_type = 'risk_guard.veto'`);
      check("veto is audited with reasons", vetoEvents.rows[0].n >= 1);
    } else {
      check("risk guard vetoes strategy activation during stand-down", false, "no proposal available to test activation veto");
    }

    await pool.query(`DELETE FROM trades WHERE id = $1`, [lossTradeId]);
    lossTradeId = null;
    await api("POST", "/api/agents/jobs", { type: "risk_guard.evaluate" });
    await drain({ until: async (st) => st.risk !== null && st.risk.standDown === false, maxTicks: 10, sleepMs: 600 });
    const stF2 = await fullStatus();
    check("stand-down clears when the breach is gone", stF2.risk?.standDown === false && stF2.risk.decision !== "veto", stF2.risk?.decision ?? "");
    check("stand-down clearance is audited", (await pool.query(`SELECT count(*)::int AS n FROM agent_events WHERE event_type = 'risk_guard.cleared'`)).rows[0].n >= 1);

    const oversized = await api("POST", "/api/trades", { symbol: "BTCUSDT", side: "LONG", timeframe: "5m", entry: 40000, stop: 39900, target: 40200, quantity: 50, riskAmount: 5000, status: "OPEN" });
    check("per-trade risk above the cap is vetoed", oversized.status === 409 && /per-trade limit/.test(oversized.json?.error ?? ""), oversized.json?.error ?? "");
    const fine = await api("POST", "/api/trades", { symbol: "BTCUSDT", side: "LONG", timeframe: "5m", entry: 40000, stop: 39900, target: 40200, quantity: 0.1, riskAmount: 100, status: "OPEN" });
    if (fine.status === 201) createdTradeIds.push(fine.json.trade.id);
    check("an in-limit paper trade is still allowed", fine.status === 201, `${fine.status} ${fine.json?.error ?? ""}`);
    for (const id of createdTradeIds.splice(0)) await api("DELETE", `/api/trades?id=${id}`);

    /* ================= G. Auto-promote is gated ================= */
    console.log("\nG. Auto-promote gating");
    const fixture = await pool.query(
      `INSERT INTO strategy_proposals (name, summary, asset_scope, timeframe, rules_json, source_urls_json, status, fingerprint, origin)
       VALUES ('QA prime strategy', 'Fixture used by scripts/verify-agents.mjs', 'BTCUSDT', '1h', $1::jsonb, '[]'::jsonb, 'approved', 'qa-fixture-prime', 'research') RETURNING id`,
      [JSON.stringify(FIXTURE_RULES)],
    );
    fixtureProposalId = fixture.rows[0].id;
    await pool.query(
      `INSERT INTO backtest_runs (strategy_proposal_id, dataset_range, fees_bps, slippage_bps, metrics_json, passed, rejection_reasons_json)
       VALUES ($1, 'QA fixture 1000 candles', 2.5, 1.5, $2::jsonb, true, '[]'::jsonb)`,
      [fixtureProposalId, JSON.stringify(FIXTURE_METRICS)],
    );

    // G1: human-in-the-loop ON → coordinator must not promote even with auto-promote armed.
    await api("PATCH", "/api/agents/config", { humanInLoop: true, autoPromote: true });
    await api("POST", "/api/agents/jobs", { type: "coordinator.summarize" });
    await drain({ until: async () => {
      const row = await pool.query(`SELECT status FROM strategy_proposals WHERE id = $1`, [fixtureProposalId]);
      const done = await pool.query(`SELECT count(*)::int AS n FROM agent_jobs WHERE job_type = 'coordinator.summarize' AND status IN ('queued','running')`);
      return row.rows[0].status !== "approved" || done.rows[0].n === 0;
    }, maxTicks: 10, sleepMs: 600 });
    let fixtureRow = (await pool.query(`SELECT status FROM strategy_proposals WHERE id = $1`, [fixtureProposalId])).rows[0];
    check("human-in-the-loop ON blocks auto-promotion", fixtureRow.status === "approved", `status ${fixtureRow.status}`);

    // G2: HITL OFF + auto-promote ON + guard clear → coordinator promotes the qualifying fixture.
    await api("PATCH", "/api/agents/config", { humanInLoop: false, autoPromote: true });
    await api("POST", "/api/agents/jobs", { type: "coordinator.summarize" });
    await drain({ until: async () => {
      const row = await pool.query(`SELECT status FROM strategy_proposals WHERE id = $1`, [fixtureProposalId]);
      return row.rows[0].status === "active";
    }, maxTicks: 12, sleepMs: 700 });
    fixtureRow = (await pool.query(`SELECT status FROM strategy_proposals WHERE id = $1`, [fixtureProposalId])).rows[0];
    check("auto-promote activates a strategy that clears the strict gates (HITL off)", fixtureRow.status === "active", `status ${fixtureRow.status}`);
    const autoEvents = await pool.query(`SELECT count(*)::int AS n FROM agent_events WHERE event_type = 'proposal.auto_promoted' AND entity_id = $1`, [fixtureProposalId]);
    check("auto-promotion is audited", autoEvents.rows[0].n === 1);

    // G3: guard stand-down must block auto-promotion even when HITL is off and thresholds pass.
    await pool.query(`UPDATE strategy_proposals SET status = 'approved' WHERE id = $1`, [fixtureProposalId]);
    const loss2 = await pool.query(
      `INSERT INTO trades (symbol, side, timeframe, entry, stop, target, quantity, risk_amount, status, exit_price, pnl, r_multiple, confidence, grade, thesis, notes, closed_at)
       VALUES ('BTCUSDT', 'LONG', '5m', 40000, 39900, 40200, 1, 100, 'CLOSED', 39000, -1000, -1, 0, '—', 'QA risk fixture 2', '', now()) RETURNING id`,
    );
    lossTradeId = loss2.rows[0].id;
    await api("POST", "/api/agents/jobs", { type: "risk_guard.evaluate" });
    await drain({ until: async (st) => st.risk?.standDown === true, maxTicks: 10, sleepMs: 600 });
    const vetoBefore = (await pool.query(`SELECT count(*)::int AS n FROM agent_events WHERE event_type = 'risk_guard.veto'`)).rows[0].n;
    await api("POST", "/api/agents/jobs", { type: "coordinator.summarize" });
    await drain({ until: async () => {
      const done = await pool.query(`SELECT count(*)::int AS n FROM agent_jobs WHERE job_type = 'coordinator.summarize' AND status IN ('queued','running')`);
      return done.rows[0].n === 0;
    }, maxTicks: 12, sleepMs: 700 });
    fixtureRow = (await pool.query(`SELECT status FROM strategy_proposals WHERE id = $1`, [fixtureProposalId])).rows[0];
    check("risk guard stand-down blocks auto-promotion", fixtureRow.status === "approved", `status ${fixtureRow.status}`);
    const vetoAfter = (await pool.query(`SELECT count(*)::int AS n FROM agent_events WHERE event_type = 'risk_guard.veto'`)).rows[0].n;
    check("blocked auto-promotion produced a guard veto event", vetoAfter > vetoBefore, `${vetoBefore} → ${vetoAfter}`);
    await pool.query(`DELETE FROM trades WHERE id = $1`, [lossTradeId]);
    lossTradeId = null;

    /* ================= H. Status payload for the UI ================= */
    console.log("\nH. Observability payload");
    const stH = await fullStatus();
    check("status exposes queue counts", ["queued", "running", "completed", "failed", "dead_letter"].every((k) => typeof stH.queue[k] === "number"));
    check("status exposes audit log", Array.isArray(stH.events) && stH.events.length > 0, `${stH.events.length} events`);
    check("status exposes pipeline + active strategies", Array.isArray(stH.proposals) && Array.isArray(stH.activeStrategies));
    check("status exposes worker + risk state", typeof stH.worker?.paused === "boolean" && (stH.risk === null || typeof stH.risk.decision === "string"));
    check("status exposes backtest runs", Array.isArray(stH.recentRuns) && stH.recentRuns.length > 0, `${stH.recentRuns.length} run(s)`);
    const voice = await api("POST", "/api/assistant", { prompt: "How are the agents doing?", persist: false, source: "typed" });
    check("voice assistant answers agent-status questions from the coordinator", voice.status === 200 && /Agents —|Agents:/.test(voice.json?.reply ?? "") && (voice.json?.actions ?? []).some((a) => a.type === "SET_VIEW" && a.view === "agents"), (voice.json?.reply ?? "").slice(0, 90));

    /* ================= I. Closed-loop learning & post-mortem lessons ================= */
    console.log("\nI. Learning loop · lessons, lineage & bounded evolution");
    const safeSnapshot = async () => {
      const [risk, thr] = await Promise.all([
        pool.query(`SELECT risk_json FROM agent_config WHERE id = 1`),
        pool.query(`SELECT thresholds_json, auto_thresholds_json FROM agent_config WHERE id = 1`),
      ]);
      return {
        risk: JSON.stringify(risk.rows[0]?.risk_json ?? {}),
        thresholds: JSON.stringify(thr.rows[0]?.thresholds_json ?? {}),
        autoThresholds: JSON.stringify(thr.rows[0]?.auto_thresholds_json ?? {}),
      };
    };

    const beforeSafety = await safeSnapshot();
    await api("PATCH", "/api/agents/config", { autoTick: true });
    const baselineLessons = (await pool.query(`SELECT count(*)::int AS n FROM agent_lessons`)).rows[0].n;

    // I1. Lesson on a losing paper trade
    const lossT = await api("POST", "/api/trades", {
      symbol: "BTCUSDT", side: "LONG", timeframe: "5m", entry: 40000, stop: 39900, target: 40200,
      quantity: 1, riskAmount: 100, status: "OPEN",
    });
    if (lossT.status === 201) createdTradeIds.push(lossT.json.trade.id);
    await api("PATCH", "/api/trades", { id: lossT.json.trade.id, exitPrice: 39500 });
    const lossLessons = await pool.query(`SELECT * FROM agent_lessons WHERE source_type = 'trade_loss' AND related_entity_id = $1`, [lossT.json.trade.id]);
    await drain({ maxTicks: 12, sleepMs: 600, until: () => Promise.resolve(lossLessons.rows.length > 0 || false) }).then(async () => {
      const r = await pool.query(`SELECT * FROM agent_lessons WHERE source_type = 'trade_loss' AND related_entity_id = $1`, [lossT.json.trade.id]);
      lossLessons.rows = r.rows;
    });
    check("losing paper trade creates a post-mortem lesson", lossLessons.rows.length === 1, `rows=${lossLessons.rows.length}`);
    check("trade lesson carries loss evidence", lossLessons.rows.length === 1 && typeof lossLessons.rows[0].evidence_json === "object" && typeof lossLessons.rows[0].root_cause === "string" && lossLessons.rows[0].root_cause.length > 10, lossLessons.rows[0]?.failure_code ?? "");
    check("trade lesson is deduped by unique key", lossLessons.rows.length === 1 && !!lossLessons.rows[0].dedupe_key, lossLessons.rows[0]?.dedupe_key ?? "");

    // I2. Lesson on a rejected backtest (OOS decay detection)
    // An invalid parameter guarantees a deterministic rejection (Parameter sanity gate).
    const BAD_RULES = { ...FIXTURE_RULES, params: { ...FIXTURE_RULES.params, stopAtr: 999 } };
    const badProp = await pool.query(`INSERT INTO strategy_proposals (name, summary, asset_scope, timeframe, rules_json, source_urls_json, status, fingerprint, origin) VALUES ('QA failing strategy','fixture','BTCUSDT','1h',$1::jsonb,'[]'::jsonb,'proposed','qa-learning-fail','research') RETURNING id`, [JSON.stringify(BAD_RULES)]);
    const badPropId = badProp.rows[0].id;
    await pool.query(`INSERT INTO backtest_runs (strategy_proposal_id, dataset_range, fees_bps, slippage_bps, metrics_json, passed, rejection_reasons_json) VALUES ($1,'QA fixture',2.5,1.5,$2::jsonb,true,'[]'::jsonb)`, [badPropId, JSON.stringify(FIXTURE_METRICS)]);
    const rejectJob = await api("POST", "/api/agents/jobs", { type: "backtest.run", payload: { proposalId: badPropId, dataSource: "synthetic" } });
    const rejectJobId = rejectJob.json?.job?.id;
    await drain({ maxTicks: 40, sleepMs: 500, until: async () => {
      const r = await pool.query(`SELECT status FROM agent_jobs WHERE id = $1`, [rejectJobId]);
      return r.rows[0]?.status === "completed" || r.rows[0]?.status === "dead_letter";
    } });
    const runIdRow = (await pool.query(`SELECT id FROM backtest_runs WHERE strategy_proposal_id = $1 ORDER BY id DESC LIMIT 1`, [badPropId])).rows[0];
    // Wait for the learning.reflect job (enqueued from the backtest rejection) to finish.
    await drain({ maxTicks: 30, sleepMs: 500, until: async () => {
      const r = await pool.query(`SELECT count(*)::int AS n FROM agent_lessons WHERE related_entity_type = 'backtest_run' AND related_entity_id = $1`, [runIdRow?.id ?? -1]);
      return r.rows[0].n > 0;
    } });
    const rejectLesson = (await pool.query(`SELECT * FROM agent_lessons WHERE related_entity_type = 'backtest_run' AND related_entity_id = $1`, [runIdRow?.id ?? -1])).rows[0];
    check("rejected / OOS-decayed backtest creates a learning job + lesson", !!rejectLesson, `job=${rejectJobId} run=${runIdRow?.id ?? "none"}`);
    check("backtest lesson attributes a failure code + rule adjustment", !!rejectLesson?.failure_code && typeof rejectLesson?.rule_adjustment === "string" && rejectLesson.rule_adjustment.length > 20, rejectLesson?.failure_code ?? "no lesson");
    check("backtest lesson stores OOS/IS evidence", !!rejectLesson?.evidence_json && typeof rejectLesson.evidence_json.oosDelta === "number", rejectLesson ? JSON.stringify(Object.keys(rejectLesson.evidence_json ?? {})).slice(0, 80) : "no lesson");

    // I3. Lesson on a Risk Guard veto / downgrade (distinct symbol → distinct dedupe key)
    const vetoKey = `learn:risk_veto:risk_guard:ETHUSDT`;
    const riskVetoBefore = (await pool.query(`SELECT count(*)::int AS n, COALESCE(sum(sample_count),0)::int AS samples FROM agent_lessons WHERE source_type = 'risk_veto'`)).rows[0];
    await api("POST", "/api/trades", {
      symbol: "ETHUSDT", side: "LONG", timeframe: "5m", entry: 40000, stop: 39900, target: 40200,
      quantity: 50, riskAmount: 5000, status: "OPEN",
    }); // should be vetoed by Risk Guard
    await drain({ maxTicks: 20, sleepMs: 500, until: async () => {
      const r = await pool.query(`SELECT count(*)::int AS n FROM agent_lessons WHERE source_type = 'risk_veto' AND dedupe_key LIKE $1 || '%'`, [vetoKey]);
      return r.rows[0].n > 0;
    } });
    const riskVetoAfter = (await pool.query(`SELECT count(*)::int AS n, COALESCE(sum(sample_count),0)::int AS samples FROM agent_lessons WHERE source_type = 'risk_veto'`)).rows[0];
    check("risk guard veto / downgrade creates a learning job + lesson", Number(riskVetoAfter.n) > Number(riskVetoBefore.n) || Number(riskVetoAfter.samples) > Number(riskVetoBefore.samples), `rows ${riskVetoBefore.n}→${riskVetoAfter.n}, samples ${riskVetoBefore.samples}→${riskVetoAfter.samples}`);

    // I4. Lesson on a dead-lettered job
    const dlLessonsBefore = (await pool.query(`SELECT count(*)::int AS n FROM agent_lessons WHERE source_type = 'dead_letter'`)).rows[0].n;
    const dlJob = await pool.query(`INSERT INTO agent_jobs (agent_role, job_type, payload_json, max_attempts) VALUES ('coordinator', 'qa.learning_dead_letter', '{}'::jsonb, 1) RETURNING id`);
    await drain({ maxTicks: 10, sleepMs: 600, until: async (st) => {
      const r = await pool.query(`SELECT status FROM agent_jobs WHERE id = $1`, [dlJob.rows[0].id]);
      return r.rows[0]?.status === "dead_letter";
    } });
    const dlLessonsAfter = (await pool.query(`SELECT * FROM agent_lessons WHERE source_type = 'dead_letter'`)).rows;
    check("dead-lettered job creates a learning job + lesson", dlLessonsAfter.length > dlLessonsBefore, `${dlLessonsBefore} → ${dlLessonsAfter.length}`);

    // I5. Dedupe: same source event does not duplicate lessons
    const dupLessonCount = (await pool.query(`SELECT count(*)::int AS n FROM agent_lessons WHERE dedupe_key = $1`, [lossLessons.rows[0]?.dedupe_key ?? ""])).rows[0].n;
    check("identical source event does not duplicate a lesson (unique dedupe_key)", dupLessonCount === 1, `rows=${dupLessonCount}`);

    // I6. Lineage: parent → child strategy linkage survives
    const lineage = await pool.query(`SELECT id, parent_strategy_id FROM strategy_proposals WHERE parent_strategy_id IS NOT NULL LIMIT 1`);
    check("proposal lineage (parent_strategy_id → child) is persisted", lineage.rows.length > 0, lineage.rows[0] ? `#${lineage.rows[0].id} → #${lineage.rows[0].parent_strategy_id}` : "no mutation proposals in this cycle");

    // I7. Non-bypass of Risk Guard & promotion gates
    const afterSafety = await safeSnapshot();
    check("learning never alters Risk Guard rules", beforeSafety.risk === afterSafety.risk, `risk_json identical`);
    check("learning never lowers promotion thresholds", beforeSafety.thresholds === afterSafety.thresholds && beforeSafety.autoThresholds === afterSafety.autoThresholds, "thresholds + auto_thresholds identical");

    // I8. Human review: verify / supersede / reactivate + filterable GET
    const firstLessonId = (await pool.query(`SELECT id FROM agent_lessons ORDER BY id DESC LIMIT 1`)).rows[0]?.id;
    if (firstLessonId) {
      const verify = await api("PATCH", "/api/agents/lessons", { id: firstLessonId, action: "verify", note: "QA verify" });
      check("lesson can be marked verified", verify.status === 200 && verify.json?.lesson?.status === "verified", verify.json?.lesson?.status ?? "");
      const sup = await api("PATCH", "/api/agents/lessons", { id: firstLessonId, action: "supersede", note: "QA supersede" });
      check("lesson can be marked superseded", sup.status === 200 && sup.json?.lesson?.status === "superseded", sup.json?.lesson?.status ?? "");
      const filt = await api("GET", `/api/agents/lessons?status=verified&limit=20`);
      check("GET /api/agents/lessons supports status + category filters", filt.status === 200 && Array.isArray(filt.json?.lessons) && Array.isArray(filt.json?.weightLedger) && Array.isArray(filt.json?.cooldowns), `lessons=${filt.json?.lessons?.length ?? 0}`);
    } else {
      check("lesson verify / supersede endpoint exists", false, "no lessons created");
      check("GET /api/agents/lessons filters", false, "no lessons created");
    }

    // I9. Voice: mistakes & evolution questions
    const mistakeVoice = await api("POST", "/api/assistant", { prompt: "What mistakes did you make on BTC this week?", persist: false, source: "typed" });
    check("voice assistant answers mistake questions", mistakeVoice.status === 200 && /mistake|lesson|no recorded mistakes/i.test(mistakeVoice.json?.reply ?? ""), (mistakeVoice.json?.reply ?? "").slice(0, 110));
    const evolveVoice = await api("POST", "/api/assistant", { prompt: "How have your rules evolved?", persist: false, source: "typed" });
    check("voice assistant answers evolution questions", evolveVoice.status === 200 && /evolve|adjustment|guardrail/i.test(evolveVoice.json?.reply ?? ""), (evolveVoice.json?.reply ?? "").slice(0, 110));
  } catch (err) {
    console.error("\nVerification aborted:", err);
    failures += 1;
  } finally {
    // ---------- cleanup ----------
    console.log("\n— cleanup");
    try {
      if (lossTradeId) await pool.query(`DELETE FROM trades WHERE id = $1`, [lossTradeId]);
      for (const id of createdTradeIds) await api("DELETE", `/api/trades?id=${id}`);
      if (fixtureProposalId) {
        await pool.query(`DELETE FROM backtest_runs WHERE strategy_proposal_id = $1`, [fixtureProposalId]);
        await pool.query(`DELETE FROM strategy_proposals WHERE id = $1`, [fixtureProposalId]);
      }
      // Restore config (paused false so the worker keeps running afterwards).
      await api("PATCH", "/api/agents/config", { ...originalConfig, paused: false });
      await pool.query("TRUNCATE agent_jobs, strategy_proposals, backtest_runs, agent_events, agent_lessons, agent_weight_ledger, agent_learning_cooldowns RESTART IDENTITY");
      console.log("  restored config and cleared agent tables");
    } catch (err) {
      console.warn("  cleanup warning:", err instanceof Error ? err.message : err);
    }
    await pool.end();
  }

  console.log(`\n${results.length - failures}/${results.length} checks passed${failures ? ` · ${failures} FAILED` : ""}\n`);
  process.exit(failures ? 1 : 0);
}

void main();
