import { NextResponse } from "next/server";
import { ensureAgentSchema, enqueueJob, logEvent } from "@/lib/agents/db";
import { ensureBackgroundWorker, getAgentStatus } from "@/lib/agents/runtime";
import { JOB_ROLES, JobType } from "@/lib/agents/types";

export const dynamic = "force-dynamic";

const JOB_TYPES = Object.keys(JOB_ROLES) as JobType[];

export async function GET(req: Request) {
  try {
    ensureBackgroundWorker();
    const url = new URL(req.url);
    const statusFilter = url.searchParams.get("status");
    const status = await getAgentStatus();
    const jobs = statusFilter ? status.jobs.filter((j) => j.status === statusFilter) : status.jobs;
    return NextResponse.json({ jobs, counts: status.queue });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not list jobs" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const b = await req.json().catch(() => ({}));
  const type = String(b.type ?? "") as JobType;
  if (!JOB_TYPES.includes(type)) {
    return NextResponse.json({ error: `type must be one of ${JOB_TYPES.join(", ")}` }, { status: 400 });
  }
  const payload: Record<string, unknown> = b.payload && typeof b.payload === "object" ? { ...(b.payload as Record<string, unknown>) } : {};
  if (type === "backtest.run") {
    const proposalId = Number(payload.proposalId);
    if (!Number.isInteger(proposalId) || proposalId <= 0) {
      return NextResponse.json({ error: "backtest.run requires payload.proposalId (a proposal to validate)." }, { status: 400 });
    }
    payload.proposalId = proposalId;
    if (payload.dataSource !== "synthetic") payload.dataSource = "auto";
  }
  if (type === "research.scan" && b.force === true) payload.force = true;
  if (b.maxAttempts !== undefined) {
    const maxAttempts = Number(b.maxAttempts);
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10) {
      return NextResponse.json({ error: "maxAttempts must be an integer between 1 and 10." }, { status: 400 });
    }
  }
  try {
    await ensureAgentSchema();
    ensureBackgroundWorker();
    const job = await enqueueJob({ type, payload, maxAttempts: b.maxAttempts ? Number(b.maxAttempts) : undefined });
    await logEvent("coordinator", "job.enqueued", `Manual ${type} job #${job.id} enqueued${type === "research.scan" && payload.force === true ? " (force: rate limit bypassed)" : ""}.`, {
      entityType: "agent_job", entityId: job.id, metadata: { jobType: type, payload, actor: "human" },
    });
    return NextResponse.json({ job }, { status: 201 });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not enqueue job" }, { status: 500 });
  }
}
