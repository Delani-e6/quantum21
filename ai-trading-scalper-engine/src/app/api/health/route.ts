import { db } from "@/db";
import { sql } from "drizzle-orm";
import { ensureBackgroundWorker } from "@/lib/agents/runtime";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await db.execute(sql`select 1`);
    // The health probe is the platform's boot signal: start the autonomous agent
    // worker here so the queue drains without any open browser tab.
    try {
      ensureBackgroundWorker();
    } catch {
      /* worker boot must never fail the health check */
    }
    return Response.json({ ok: true });
  } catch {
    return Response.json({ ok: false }, { status: 500 });
  }
}
