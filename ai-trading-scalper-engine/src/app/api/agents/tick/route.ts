import { NextResponse } from "next/server";
import { ensureBackgroundWorker, runTick } from "@/lib/agents/runtime";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const b = await req.json().catch(() => ({}));
  const workerToken = process.env.TALON_WORKER_TOKEN;
  if (workerToken && req.headers.get("x-talon-worker-token") !== workerToken) {
    return NextResponse.json({ error: "Worker token required." }, { status: 401 });
  }
  ensureBackgroundWorker();
  try {
    const max = Number.isFinite(Number(b.max)) ? Number(b.max) : 3;
    const result = await runTick({ max, force: b.force === true });
    return NextResponse.json(result, { status: result.paused ? 423 : 200 });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Tick failed" }, { status: 500 });
  }
}
