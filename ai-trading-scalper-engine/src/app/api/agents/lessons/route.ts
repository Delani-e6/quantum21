import { NextResponse } from "next/server";
import { listLearningData, normalizeLessonFilters, updateLessonStatus } from "@/lib/agents/learning";
import { ensureBackgroundWorker } from "@/lib/agents/runtime";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    ensureBackgroundWorker();
    const q = new URL(req.url).searchParams;
    const filters = normalizeLessonFilters({
      category: q.get("category") ?? undefined,
      failureCode: q.get("failureCode") ?? undefined,
      status: q.get("status") ?? undefined,
    });
    const data = await listLearningData({ ...filters, limit: Number(q.get("limit") ?? 100) });
    return NextResponse.json(data);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not read lesson ledger." }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  const b = await req.json().catch(() => ({}));
  const id = Number(b.id);
  const action = String(b.action ?? "");
  const status = action === "verify" ? "verified" : action === "supersede" ? "superseded" : action === "reactivate" ? "active" : "";
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "A valid lesson id is required." }, { status: 400 });
  if (!status) return NextResponse.json({ error: "action must be verify, supersede, or reactivate." }, { status: 400 });
  try {
    const result = await updateLessonStatus(id, status, typeof b.note === "string" ? b.note : undefined);
    return NextResponse.json(result, { status: result.ok ? 200 : result.status ?? 400 });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not update lesson." }, { status: 500 });
  }
}
