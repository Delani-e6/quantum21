import { NextResponse } from "next/server";
import { db } from "@/db";
import { alerts, analyses } from "@/db/schema";
import { desc, eq } from "drizzle-orm";
import { fireAlert, startAlertWatcher } from "@/lib/alert-watcher";

export const dynamic = "force-dynamic";

export async function GET() {
  const [a, reads] = await Promise.all([
    db.select().from(alerts).orderBy(desc(alerts.id)).limit(100),
    db.select().from(analyses).orderBy(desc(analyses.id)).limit(30),
  ]);
  return NextResponse.json({ alerts: a, analyses: reads });
}

export async function POST(req: Request) {
  const b = await req.json().catch(() => ({}));
  if (b.kind === "analysis") {
    const [row] = await db.insert(analyses).values({
      symbol: String(b.symbol), timeframe: String(b.timeframe), bias: String(b.bias),
      confidence: Math.round(Number(b.confidence) || 0), grade: String(b.grade ?? "—"),
      price: Number(b.price) || 0, summary: String(b.summary ?? "").slice(0, 900),
    }).returning();
    return NextResponse.json({ analysis: row }, { status: 201 });
  }
  const price = Number(b.price);
  if (!b.symbol || !isFinite(price) || price <= 0) return NextResponse.json({ error: "Pick a symbol and a real price." }, { status: 400 });
  startAlertWatcher();
  const [row] = await db.insert(alerts).values({
    symbol: String(b.symbol), condition: b.condition === "BELOW" ? "BELOW" : "ABOVE",
    price, note: String(b.note ?? "").slice(0, 300),
  }).returning();
  return NextResponse.json({ alert: row }, { status: 201 });
}

export async function PATCH(req: Request) {
  const b = await req.json().catch(() => ({}));
  // The browser saw the level hit: fire through the shared once-only path so the phone gets it too.
  if (b.triggered === true && b.active === false) {
    await fireAlert(Number(b.id)).catch(() => false);
    return NextResponse.json({ ok: true });
  }
  const [row] = await db.update(alerts).set({ active: !!b.active }).where(eq(alerts.id, Number(b.id))).returning();
  return NextResponse.json({ alert: row });
}

export async function DELETE(req: Request) {
  await db.delete(alerts).where(eq(alerts.id, Number(new URL(req.url).searchParams.get("id"))));
  return NextResponse.json({ ok: true });
}
