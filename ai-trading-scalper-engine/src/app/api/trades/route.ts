import { NextResponse } from "next/server";
import { db } from "@/db";
import { trades } from "@/db/schema";
import { desc, eq } from "drizzle-orm";
import { roundTripCostRate } from "@/lib/engine";
import { getAgentConfig } from "@/lib/agents/db";
import { evaluateRiskGuard } from "@/lib/agents/risk";
import { enqueueLearningReflect } from "@/lib/agents/learning";
import { instrument } from "@/lib/engine";

export const dynamic = "force-dynamic";

export async function GET() {
  const rows = await db.select().from(trades).orderBy(desc(trades.id)).limit(200);
  return NextResponse.json({ trades: rows });
}

export async function POST(req: Request) {
  const b = await req.json().catch(() => ({}));
  const entry = Number(b.entry), stop = Number(b.stop), target = Number(b.target);
  if (!b.symbol || ![entry, stop, target].every((n) => isFinite(n) && n > 0) || entry === stop) {
    return NextResponse.json({ error: "Symbol, entry, stop and target are required — and the stop can't equal the entry." }, { status: 400 });
  }
  const nextStatus = b.status === "PLANNED" ? "PLANNED" : "OPEN";
  // Risk guard: no new exposure while a stand-down is active or a hard limit is breached.
  if (nextStatus === "OPEN") {
    try {
      const config = await getAgentConfig();
      const guard = await evaluateRiskGuard(config, {
        intent: "open_trade",
        symbol: String(b.symbol),
        riskAmount: Number(b.riskAmount) || 0,
        side: b.side === "SHORT" ? "SHORT" : "LONG",
        grade: typeof b.grade === "string" ? b.grade : undefined,
        actor: "human",
      });
      if (guard.decision === "veto") {
        return NextResponse.json(
          { error: `Risk guard veto: ${guard.reasons.join("; ")}`, risk: guard },
          { status: 409 },
        );
      }
    } catch (err) {
      console.warn("[agents] risk guard unavailable for trade gate:", err instanceof Error ? err.message : err);
    }
  }
  const [row] = await db.insert(trades).values({
    symbol: String(b.symbol), side: b.side === "SHORT" ? "SHORT" : "LONG",
    timeframe: String(b.timeframe ?? "5m"), entry, stop, target,
    quantity: Number(b.quantity) || 0, riskAmount: Number(b.riskAmount) || 0,
    status: nextStatus,
    confidence: Math.round(Number(b.confidence) || 0), grade: String(b.grade ?? "—"),
    thesis: String(b.thesis ?? "").slice(0, 900), notes: String(b.notes ?? "").slice(0, 900),
  }).returning();
  return NextResponse.json({ trade: row }, { status: 201 });
}

export async function PATCH(req: Request) {
  const b = await req.json().catch(() => ({}));
  const id = Number(b.id);
  const [t] = await db.select().from(trades).where(eq(trades.id, id));
  if (!t) return NextResponse.json({ error: "Trade not found" }, { status: 404 });
  if (b.action === "activate") {
    try {
      const config = await getAgentConfig();
      const guard = await evaluateRiskGuard(config, { intent: "open_trade", symbol: t.symbol, riskAmount: t.riskAmount, side: t.side === "SHORT" ? "SHORT" : "LONG", grade: t.grade, actor: "human" });
      if (guard.decision === "veto") {
        return NextResponse.json({ error: `Risk guard veto: ${guard.reasons.join("; ")}`, risk: guard }, { status: 409 });
      }
    } catch (err) {
      console.warn("[agents] risk guard unavailable for trade activation:", err instanceof Error ? err.message : err);
    }
    const [row] = await db.update(trades).set({ status: "OPEN" }).where(eq(trades.id, id)).returning();
    return NextResponse.json({ trade: row });
  }
  if (b.action === "notes") {
    const [row] = await db.update(trades).set({ notes: String(b.notes ?? "").slice(0, 900) }).where(eq(trades.id, id)).returning();
    return NextResponse.json({ trade: row });
  }
  const exitPrice = Number(b.exitPrice);
  if (!isFinite(exitPrice) || exitPrice <= 0) return NextResponse.json({ error: "Enter a valid exit price." }, { status: 400 });
  const dir = t.side === "LONG" ? 1 : -1;
  const risk = Math.abs(t.entry - t.stop);
  const fees = t.quantity * t.entry * roundTripCostRate(t.symbol);
  const pnl = (exitPrice - t.entry) * dir * t.quantity - fees;
  const rMultiple = risk ? ((exitPrice - t.entry) * dir) / risk : 0;
  const closedAt = new Date();
  const [row] = await db.update(trades)
    .set({ status: "CLOSED", exitPrice, pnl, rMultiple, closedAt, notes: b.notes !== undefined ? String(b.notes).slice(0, 900) : t.notes })
    .where(eq(trades.id, id)).returning();

  // Queue post-mortem reflection after every loss or premature/manual exit.
  // This is async + deduped, and cannot alter this close, any order, or Risk Guard.
  const missedTarget = t.side === "LONG" ? exitPrice < t.target : exitPrice > t.target;
  if (pnl < 0 || missedTarget) {
    const inst = instrument(t.symbol);
    const riskAmount = Math.max(Math.abs(t.entry - t.stop) * (t.quantity || 0), 1e-6);
    const costR = fees / riskAmount;
    const failureCode = costR >= 0.25 ? "spread_drag" : pnl < 0 && Math.abs(rMultiple) >= 0.85 ? "spike_stopout" : undefined;
    void enqueueLearningReflect({
      sourceType: "trade_loss",
      entityType: "trade",
      entityId: t.id,
      symbol: t.symbol,
      timeframe: t.timeframe,
      feedSource: inst.provider === "binance" ? "BINANCE" : inst.provider === "deriv" ? "DERIV" : inst.provider === "yahoo" ? "YAHOO" : "SIM",
      rootCause: pnl < 0
        ? `Paper ${t.side.toLowerCase()} closed at ${exitPrice} for ${pnl.toFixed(2)} after ${rMultiple.toFixed(2)}R; planned target was ${t.target}.`
        : `Paper ${t.side.toLowerCase()} was closed at ${exitPrice} before its target ${t.target}; take-profit was not reached.`,
      failureCode,
      confidence: pnl < 0 ? 0.72 : 0.52,
      evidence: {
        tradeId: t.id,
        side: t.side,
        entry: t.entry,
        stop: t.stop,
        target: t.target,
        exitPrice,
        pnl,
        rMultiple,
        quantity: t.quantity,
        feeCost: fees,
        costR,
        missedTarget,
        confidence: t.confidence,
        grade: t.grade,
        closedAt: closedAt.toISOString(),
      },
    }).catch((err) => console.warn("[learning] trade reflection enqueue failed:", err instanceof Error ? err.message : err));
  }
  return NextResponse.json({ trade: row });
}

export async function DELETE(req: Request) {
  const id = Number(new URL(req.url).searchParams.get("id"));
  await db.delete(trades).where(eq(trades.id, id));
  return NextResponse.json({ ok: true });
}
