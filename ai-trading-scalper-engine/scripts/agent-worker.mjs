#!/usr/bin/env node
// TALON autonomous agent worker — optional standalone poller.
//
// The app already starts an in-process worker from /api/health when it boots
// (set TALON_AGENT_WORKER=0 to disable that). This script is for deployments
// that prefer a separate worker process or run several web instances:
//
//   node scripts/agent-worker.mjs
//   TALON_BASE_URL=https://your-app TALON_AGENT_TICK_MS=15000 node scripts/agent-worker.mjs
//
// Every tick claims jobs atomically in PostgreSQL (FOR UPDATE SKIP LOCKED), so
// running multiple workers is safe and no job is processed twice.

const BASE = (process.env.TALON_BASE_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
const INTERVAL = Math.max(2000, Number(process.env.TALON_AGENT_TICK_MS || 15000));
const TOKEN = process.env.TALON_WORKER_TOKEN || "";
const MAX_JOBS = Math.min(10, Math.max(1, Number(process.env.TALON_AGENT_MAX_JOBS || 4)));
const ONCE = process.argv.includes("--once");

const stamp = () => new Date().toISOString().slice(11, 19);

async function tick() {
  try {
    const res = await fetch(`${BASE}/api/agents/tick`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(TOKEN ? { "x-talon-worker-token": TOKEN } : {}) },
      body: JSON.stringify({ max: MAX_JOBS }),
      signal: AbortSignal.timeout(120000),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 423) {
      console.log(`[${stamp()}] paused — ${data.message ?? "worker paused in Agent Operations"}`);
      return;
    }
    if (!res.ok) {
      console.error(`[${stamp()}] tick failed (HTTP ${res.status}): ${data.error ?? "unknown error"}`);
      return;
    }
    if (data.processed) {
      console.log(`[${stamp()}] ${data.message}`);
      for (const j of data.jobs ?? []) {
        console.log(`   · job #${j.jobId} ${j.jobType} → ${j.status}${j.error ? ` (${j.error})` : ""}`);
      }
    } else if (ONCE) {
      console.log(`[${stamp()}] ${data.message}`);
    }
  } catch (err) {
    console.error(`[${stamp()}] could not reach ${BASE}: ${err instanceof Error ? err.message : err}`);
  }
}

async function main() {
  console.log(`TALON agent worker → ${BASE} · every ${INTERVAL}ms · max ${MAX_JOBS} job(s) per tick`);
  await tick();
  if (ONCE) return;
  const timer = setInterval(tick, INTERVAL);
  const stop = () => {
    clearInterval(timer);
    console.log("\nworker stopped");
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

void main();
