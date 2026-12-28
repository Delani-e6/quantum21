import { NextResponse } from "next/server";
import { ensureBackgroundWorker, getAgentStatus } from "@/lib/agents/runtime";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    ensureBackgroundWorker();
    const status = await getAgentStatus();
    return NextResponse.json(status);
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not read agent status" }, { status: 500 });
  }
}
