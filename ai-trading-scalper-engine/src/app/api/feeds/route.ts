import { NextResponse } from "next/server";
import { feedSnapshot } from "@/lib/feed-health";
import { ALLOW_SIM, probeFeeds } from "@/lib/market";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (new URL(req.url).searchParams.get("probe") === "1") await probeFeeds();
  const venues = feedSnapshot();
  const attempted = venues.filter((v) => v.status !== "idle");
  const overall = !attempted.length ? "idle" : attempted.every((v) => v.status === "down") ? "down" : attempted.some((v) => v.status !== "healthy") ? "degraded" : "healthy";
  return NextResponse.json({ overall, allowSim: ALLOW_SIM, venues, at: Date.now() });
}
