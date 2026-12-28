import { NextResponse } from "next/server";
import { sendTelegram, telegramConfigured } from "@/lib/notify";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ telegram: telegramConfigured() });
}

/** Sends a test message so you can confirm the phone link works. */
export async function POST() {
  const r = await sendTelegram("TALON test: phone alerts are connected.");
  return NextResponse.json(r, { status: r.ok ? 200 : 502 });
}
