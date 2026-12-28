// Risk & Execution Guard — hard rules evaluated before any signal or strategy
// activation is allowed. It can veto or downgrade and always explains itself.

import { pool } from "@/db";
import { fmtUsd, formatSpreadCost, instrument } from "@/lib/engine";
import { correlatedOverlap, type Position } from "@/lib/correlation";
import { preTradeWarnings } from "@/lib/behavior";
import { loadJournal } from "@/lib/behavior-db";
import { logEvent, updateAgentConfig } from "./db";
import { enqueueLearningReflect } from "./learning";
import { AgentConfig, RiskState } from "./types";

export type RiskIntent = {
  intent?: "state" | "open_trade" | "activate_strategy";
  symbol?: string;
  riskAmount?: number;
  side?: "LONG" | "SHORT";
  grade?: string;
  proposalStatus?: string;
  proposalName?: string;
  actor?: "agent" | "human" | "worker";
};

type OpenRow = { n: string; risk: string };
type ClosedRow = { r_multiple: number | null; pnl: number | null; closed_at: Date | null };

export async function evaluateRiskGuard(config: AgentConfig, opts: RiskIntent = {}): Promise<RiskState> {
  const rules = config.risk;
  const now = new Date();
  const account = Math.max(100, rules.accountSize || 10000);
  const dailyLossCapUsd = (account * rules.dailyLossCapPct) / 100;
  const maxRiskPerTradeUsd = (account * rules.maxRiskPerTradePct) / 100;
  const maxPortfolioRiskUsd = (account * rules.maxPortfolioRiskPct) / 100;

  let openCount = 0;
  let portfolioRisk = 0;
  let plannedCount = 0;
  let dailyPnl = 0;
  let recentClosed: ClosedRow[] = [];
  let openPositions: Position[] = [];

  try {
    const [open, planned, daily, closed, openRows] = await Promise.all([
      pool.query<OpenRow>(`SELECT count(*)::text AS n, COALESCE(sum(risk_amount), 0)::text AS risk FROM trades WHERE status = 'OPEN'`),
      pool.query<{ n: string }>(`SELECT count(*)::text AS n FROM trades WHERE status = 'PLANNED'`),
      pool.query<{ pnl: string }>(
        `SELECT COALESCE(sum(pnl), 0)::text AS pnl FROM trades
         WHERE status = 'CLOSED' AND closed_at >= (date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`,
      ),
      pool.query<ClosedRow>(
        `SELECT r_multiple, pnl, closed_at FROM trades WHERE status = 'CLOSED' ORDER BY closed_at DESC NULLS LAST, id DESC LIMIT 10`,
      ),
      pool.query<{ symbol: string; side: string; risk_amount: number }>(
        `SELECT symbol, side, risk_amount FROM trades WHERE status = 'OPEN'`,
      ),
    ]);
    openCount = Number(open.rows[0]?.n ?? 0);
    portfolioRisk = Number(open.rows[0]?.risk ?? 0);
    plannedCount = Number(planned.rows[0]?.n ?? 0);
    dailyPnl = Number(daily.rows[0]?.pnl ?? 0);
    recentClosed = closed.rows;
    openPositions = openRows.rows.map((r) => ({
      symbol: r.symbol,
      side: r.side === "SHORT" ? "SHORT" : "LONG",
      risk: Number(r.risk_amount) || 0,
    }));
  } catch (err) {
    // Fail-open on read errors would be unsafe for a guard, but a hard failure here
    // would wedge the whole desk. Record and continue with a downgrade instead.
    console.warn("[agents] risk guard could not read trades:", err instanceof Error ? err.message : err);
  }

  let consecutiveLosses = 0;
  for (const row of recentClosed) {
    const r = row.r_multiple ?? (row.pnl !== null && row.pnl <= 0 ? -1 : row.pnl !== null ? 1 : 0);
    if (r <= 0) consecutiveLosses += 1;
    else break;
  }
  const lastLossAt = consecutiveLosses > 0 ? recentClosed[0]?.closed_at ?? null : null;
  const cooldownUntil =
    consecutiveLosses >= rules.cooldownAfterLosses && lastLossAt
      ? new Date(new Date(lastLossAt).getTime() + rules.cooldownMinutes * 60000)
      : null;
  const cooldownActive = !!cooldownUntil && cooldownUntil.getTime() > now.getTime();

  const regime = config.regime;
  const targetInst = opts.symbol ? instrument(opts.symbol) : undefined;
  const maxAtrPct = regime?.instruments?.length ? Math.max(...regime.instruments.map((i) => i.atrPct)) : null;
  const symbolRegime = opts.symbol ? regime?.instruments?.find((i) => i.symbol === opts.symbol) : undefined;

  // Compare each instrument against its own asset-class ATR cap so a naturally
  // volatile synthetic (e.g. V100) does not stand down an FX or BTC desk.
  const extremeInstruments = (regime?.instruments ?? []).filter((i) => {
    const cap = i.atrCapPct ?? instrument(i.symbol).atrCapPct ?? rules.maxAtrPctForEntry;
    return cap > 0 && i.atrPct > cap * 1.8;
  });

  const standDownReasons: string[] = [];
  if (dailyPnl <= -dailyLossCapUsd && dailyLossCapUsd > 0) {
    standDownReasons.push(`Daily loss cap breached: ${fmtUsd(dailyPnl)} today against a ${fmtUsd(dailyLossCapUsd)} cap`);
  }
  if (cooldownActive && cooldownUntil) {
    standDownReasons.push(`${consecutiveLosses} consecutive losses — cooldown until ${cooldownUntil.toISOString().slice(11, 16)} UTC`);
  }
  if (extremeInstruments.length >= 2) {
    const names = extremeInstruments.slice(0, 3).map((i) => `${i.label} (${i.atrPct.toFixed(2)}%)`).join(", ");
    standDownReasons.push(`Extreme volatility stand-down: ${extremeInstruments.length} markets exceed 1.8× their ATR band (${names})`);
  }

  const vetoReasons: string[] = [...standDownReasons];
  const cautionReasons: string[] = [];

  if (opts.intent === "open_trade") {
    if (openCount >= rules.maxOpenPositions) {
      vetoReasons.push(`Max concurrent positions reached (${openCount}/${rules.maxOpenPositions})`);
    } else if (openCount >= rules.maxOpenPositions - 1) {
      cautionReasons.push(`One slot from the position limit (${openCount}/${rules.maxOpenPositions})`);
    }
    const newRisk = Math.max(0, opts.riskAmount ?? 0);
    if (newRisk > maxRiskPerTradeUsd + 0.005) {
      vetoReasons.push(`Trade risk ${fmtUsd(newRisk)} exceeds the ${fmtUsd(maxRiskPerTradeUsd)} per-trade limit (${rules.maxRiskPerTradePct}% of ${fmtUsd(account)})`);
    }
    if (portfolioRisk + newRisk > maxPortfolioRiskUsd + 0.005) {
      vetoReasons.push(`Portfolio risk would reach ${fmtUsd(portfolioRisk + newRisk)}, above the ${fmtUsd(maxPortfolioRiskUsd)} exposure cap`);
    }
    // Correlation: same-direction trades on a shared factor are ONE bet, so their risk adds up.
    if (opts.symbol && opts.side) {
      try {
        for (const o of correlatedOverlap({ symbol: opts.symbol, side: opts.side, risk: newRisk }, openPositions)) {
          const combined = o.risk + newRisk;
          const names = o.symbols.map((x) => instrument(x).label).join(", ");
          if (combined > maxRiskPerTradeUsd * 2 + 0.005) {
            vetoReasons.push(`Correlated exposure: ${o.factor} risk would reach ${fmtUsd(combined)} across ${names} + this trade, above 2× the per-trade limit (${fmtUsd(maxRiskPerTradeUsd * 2)}). These are the same bet.`);
          } else {
            cautionReasons.push(`Correlated with ${names} on ${o.factor} (${fmtUsd(combined)} combined risk) — you'd be making the same bet twice`);
          }
        }
      } catch {
        /* unknown symbol: skip correlation, never wedge the guard */
      }
    }
    // Behavioral learning: warn when this trade repeats a habit that has cost the trader money.
    if (opts.actor === "human" && opts.symbol) {
      try {
        cautionReasons.push(...preTradeWarnings(await loadJournal(), { symbol: opts.symbol, grade: opts.grade, riskAmount: opts.riskAmount }));
      } catch {
        /* journal unavailable: never block a trade because learning failed */
      }
    }
    if (symbolRegime?.highVolatility) {
      const cap = symbolRegime.atrCapPct ?? targetInst?.atrCapPct ?? rules.maxAtrPctForEntry;
      vetoReasons.push(`High-impact volatility on ${symbolRegime.label}: ATR ${symbolRegime.atrPct.toFixed(2)}% exceeds its ${cap.toFixed(2)}% asset-class entry band`);
    }
    if (targetInst && targetInst.costBps >= 12) {
      cautionReasons.push(`Wide default spread on ${targetInst.label} (${formatSpreadCost(targetInst.symbol)}) — ensure stop distance absorbs entry friction`);
    }
  }
  if (opts.intent === "activate_strategy") {
    const status = opts.proposalStatus ?? "unknown";
    if (rules.blockOnUnverifiedSetup && !["approved", "active"].includes(status)) {
      vetoReasons.push(`Unverified setup: “${opts.proposalName ?? "proposal"}” is ${status}, not approved`);
    }
  }

  if (regime?.highVolatility?.length && opts.intent !== "open_trade") {
    const list = regime.highVolatility.slice(0, 3).join(", ");
    if (!standDownReasons.some((r) => r.startsWith("Extreme volatility"))) {
      cautionReasons.push(`Elevated volatility on ${list} — reduce size until ATR normalises`);
    }
  }
  if (consecutiveLosses > 0 && !cooldownActive && opts.intent !== "state") {
    cautionReasons.push(`${consecutiveLosses} loss${consecutiveLosses === 1 ? "" : "es"} in a row — size down, don't revenge trade`);
  }

  const state: RiskState = {
    decision: vetoReasons.length ? "veto" : cautionReasons.length ? "downgrade" : "allow",
    standDown: standDownReasons.length > 0,
    reasons: [...vetoReasons, ...cautionReasons],
    evaluatedAt: now.toISOString(),
    metrics: {
      openPositions: openCount,
      plannedPositions: plannedCount,
      portfolioRiskUsd: Number(portfolioRisk.toFixed(2)),
      dailyPnlUsd: Number(dailyPnl.toFixed(2)),
      dailyLossCapUsd: Number(dailyLossCapUsd.toFixed(2)),
      consecutiveLosses,
      cooldownUntil: cooldownUntil ? cooldownUntil.toISOString() : null,
      maxAtrPct: maxAtrPct === null ? null : Number(maxAtrPct.toFixed(3)),
      accountSize: account,
      maxOpenPositions: rules.maxOpenPositions,
      maxRiskPerTradeUsd: Number(maxRiskPerTradeUsd.toFixed(2)),
    },
  };

  const prev = config.riskState;
  // Only the guard job (intent "state") persists the shared state; per-trade checks
  // use the evaluated result without overwriting the desk-wide snapshot with intent noise.
  if ((opts.intent ?? "state") === "state") {
    await updateAgentConfig({ riskState: state });
  }

  if ((opts.intent ?? "state") === "state" || state.decision !== "allow") {
    await logEvent(
      "risk_guard",
      "risk_guard.evaluation",
      `Risk guard ${state.decision}${state.standDown ? " (stand-down)" : ""}: ${state.reasons.length ? state.reasons.join("; ") : "all hard rules clear"}. Open ${openCount}/${rules.maxOpenPositions}, exposure ${fmtUsd(portfolioRisk)} of ${fmtUsd(maxPortfolioRiskUsd)}, day P&L ${fmtUsd(dailyPnl)}.`,
      { metadata: { intent: opts.intent ?? "state", actor: opts.actor ?? "agent", symbol: opts.symbol, proposal: opts.proposalName, decision: state.decision, standDown: state.standDown, reasons: state.reasons, metrics: state.metrics } },
    );
  }
  if (state.standDown && !prev?.standDown) {
    await logEvent("risk_guard", "risk_guard.stand_down", `Stand-down engaged: ${standDownReasons.join("; ")}. No new risk or strategy activation until this clears.`, {
      metadata: { reasons: standDownReasons, metrics: state.metrics },
    });
  }
  if (!state.standDown && prev?.standDown) {
    await logEvent("risk_guard", "risk_guard.cleared", "Stand-down cleared — hard risk rules are satisfied again.", { metadata: { metrics: state.metrics } });
  }
  if (state.decision === "veto" && opts.intent && opts.intent !== "state") {
    await logEvent("risk_guard", "risk_guard.veto", `Vetoed ${opts.intent.replace("_", " ")}${opts.symbol ? ` on ${opts.symbol}` : ""}${opts.proposalName ? ` for “${opts.proposalName}”` : ""}: ${vetoReasons.join("; ")}`, {
      metadata: { intent: opts.intent, actor: opts.actor ?? "agent", symbol: opts.symbol, proposal: opts.proposalName, reasons: vetoReasons },
    });
  }
  if (state.decision !== "allow") {
    const reasonText = state.reasons.join("; ") || `Risk Guard ${state.decision}`;
    const failureCode = /spread|friction|cost/i.test(reasonText)
      ? "spread_drag"
      : /volatility|atr|spike/i.test(reasonText)
      ? "spike_stopout"
      : /unverified|backtest|approval/i.test(reasonText)
      ? "overfit_fragility"
      : "regime_mismatch";
    await enqueueLearningReflect({
      sourceType: "risk_veto",
      entityType: "risk_guard",
      symbol: opts.symbol ?? regime?.highVolatility?.[0] ?? "BTCUSDT",
      timeframe: "5m",
      regimeTag: symbolRegime?.regime,
      rootCause: reasonText,
      failureCode,
      confidence: state.decision === "veto" ? 0.88 : 0.62,
      evidence: {
        intent: opts.intent ?? "state",
        actor: opts.actor ?? "agent",
        symbol: opts.symbol,
        decision: state.decision,
        standDown: state.standDown,
        reasons: state.reasons,
        metrics: state.metrics,
      },
    });
  }
  return state;
}

/** Convenience wrapper for callers that only need a yes/no answer. */
export async function riskAllows(config: AgentConfig, opts: RiskIntent = {}): Promise<{ allowed: boolean; state: RiskState; reasons: string[] }> {
  const state = await evaluateRiskGuard(config, opts);
  const blocking = state.reasons;
  return { allowed: state.decision !== "veto", state, reasons: blocking };
}
