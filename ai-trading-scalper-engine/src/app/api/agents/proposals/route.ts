import { NextResponse } from "next/server";
import { actOnProposal, getAgentStatus } from "@/lib/agents/runtime";
import { ProposalAction } from "@/lib/agents/runtime";

export const dynamic = "force-dynamic";

const ACTIONS: ProposalAction[] = ["activate", "approve_override", "reject", "retire", "revalidate"];

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const statusFilter = url.searchParams.get("status");
    const status = await getAgentStatus();
    const proposals = statusFilter ? status.proposals.filter((p) => p.status === statusFilter) : status.proposals;
    return NextResponse.json({ proposals, activeStrategies: status.activeStrategies, counts: status.queue });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not list proposals" }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  const b = await req.json().catch(() => ({}));
  const id = Number(b.id);
  const action = String(b.action ?? "") as ProposalAction;
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "A numeric proposal id is required." }, { status: 400 });
  if (!ACTIONS.includes(action)) return NextResponse.json({ error: `action must be one of ${ACTIONS.join(", ")}` }, { status: 400 });
  try {
    const result = await actOnProposal({ id, action, note: typeof b.note === "string" ? b.note : undefined });
    const payload = result.ok ? result : { ...result, error: result.message };
    return NextResponse.json(payload, { status: result.ok ? 200 : result.status ?? 400 });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not update proposal" }, { status: 500 });
  }
}
