import { NextResponse } from "next/server";
import { analyzeBehavior } from "@/lib/behavior";
import { loadJournal } from "@/lib/behavior-db";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const { findings, closed } = analyzeBehavior(await loadJournal());
    return NextResponse.json({ closed, minClosed: 10, findings });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Behavior analysis failed" }, { status: 500 });
  }
}
