import { NextResponse } from "next/server";
import { AgentConfigPatch, asObject, getAgentConfig, logEvent, mergeThresholdsWithDefaults, updateAgentConfig } from "@/lib/agents/db";
import { ensureBackgroundWorker } from "@/lib/agents/runtime";
import { CostAssumptions, RiskRules, Thresholds } from "@/lib/agents/types";

export const dynamic = "force-dynamic";

const T_RANGES: Record<string, [number, number]> = {
  minTrades: [5, 500],
  minProfitFactor: [0.5, 5],
  minExpectancyR: [-1, 5],
  maxDrawdownPct: [1, 100],
  minOosExpectancyR: [-1, 5],
  maxAverageCostR: [0, 5],
  minWinRatePct: [0, 95],
};
const R_RANGES: Record<string, [number, number]> = {
  accountSize: [100, 100000000],
  maxRiskPerTradePct: [0.05, 10],
  dailyLossCapPct: [0.5, 50],
  maxOpenPositions: [1, 50],
  maxPortfolioRiskPct: [0.25, 50],
  cooldownAfterLosses: [1, 10],
  cooldownMinutes: [1, 1440],
  maxAtrPctForEntry: [0.1, 20],
};
const C_RANGES: Record<string, [number, number]> = { feesBps: [0, 50], slippageBps: [0, 50] };

function pickNumbers(raw: unknown, ranges: Record<string, [number, number]>): { values: Record<string, number>; errors: string[] } | null {
  if (raw === undefined) return null;
  if (!raw || typeof raw !== "object") return { values: {}, errors: ["Expected an object."] };
  const o = asObject(raw);
  const values: Record<string, number> = {};
  const errors: string[] = [];
  for (const k of Object.keys(ranges)) {
    if (o[k] === undefined) continue;
    const n = Number(o[k]);
    const [lo, hi] = ranges[k];
    if (!Number.isFinite(n) || n < lo || n > hi) {
      errors.push(`${k} must be between ${lo} and ${hi} (got ${String(o[k])}).`);
      continue;
    }
    values[k] = n;
  }
  return { values, errors };
}

export async function GET() {
  try {
    const config = await getAgentConfig();
    return NextResponse.json({ config });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not read config" }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  const b = await req.json().catch(() => ({}));
  const patch: AgentConfigPatch = {};
  const changed: string[] = [];
  const errors: string[] = [];

  for (const key of ["paused", "autoPromote", "humanInLoop", "autoTick"] as const) {
    if (b[key] !== undefined) {
      if (typeof b[key] !== "boolean") errors.push(`${key} must be a boolean.`);
      else {
        patch[key] = b[key];
        changed.push(key);
      }
    }
  }
  if (b.researchMinIntervalSec !== undefined) {
    const n = Number(b.researchMinIntervalSec);
    if (!Number.isFinite(n) || n < 10 || n > 3600) errors.push("researchMinIntervalSec must be between 10 and 3600.");
    else {
      patch.researchMinIntervalSec = Math.round(n);
      changed.push("researchMinIntervalSec");
    }
  }
  const t = pickNumbers(b.thresholds, T_RANGES);
  if (t) {
    errors.push(...t.errors);
    if (Object.keys(t.values).length) {
      patch.thresholds = t.values as Partial<Thresholds>;
      changed.push("thresholds");
    }
  }
  const at = pickNumbers(b.autoThresholds, T_RANGES);
  if (at) {
    errors.push(...at.errors);
    if (Object.keys(at.values).length) {
      patch.autoThresholds = at.values as Partial<Thresholds>;
      changed.push("autoThresholds");
    }
  }
  const r = pickNumbers(b.risk, R_RANGES);
  if (r) {
    errors.push(...r.errors);
    if (Object.keys(r.values).length) {
      patch.risk = r.values as unknown as Partial<RiskRules>;
      changed.push("risk");
    }
  }
  const c = pickNumbers(b.costs, C_RANGES);
  if (c) {
    errors.push(...c.errors);
    if (Object.keys(c.values).length) {
      patch.costs = c.values as unknown as Partial<CostAssumptions>;
      changed.push("costs");
    }
  }
  if (errors.length) return NextResponse.json({ error: errors.join(" "), errors }, { status: 400 });
  if (!changed.length) return NextResponse.json({ error: "No valid config fields supplied." }, { status: 400 });

  try {
    ensureBackgroundWorker();
    const config = await updateAgentConfig(patch);
    // Keep stored JSON threshold objects complete after any partial patch.
    await logEvent("coordinator", "config.updated", `Agent config updated: ${changed.join(", ")}.`, {
      metadata: { changed, actor: "human", paused: config.paused, autoPromote: config.autoPromote, humanInLoop: config.humanInLoop, thresholds: config.thresholds, autoThresholds: mergeThresholdsWithDefaults(config.autoThresholds), risk: config.risk, costs: config.costs },
    });
    return NextResponse.json({ config, message: `Updated ${changed.join(", ")}.` });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not update config" }, { status: 500 });
  }
}
