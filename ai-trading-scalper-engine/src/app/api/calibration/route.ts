import { NextResponse } from "next/server";
import { getCandles } from "@/lib/market";
import { calibrate, type Calibration } from "@/lib/calibration";
import { instrument } from "@/lib/engine";

export const dynamic = "force-dynamic";
const TTL_MS = 10 * 60_000;
const cache = new Map<string, { at: number; data: Calibration & { source: string } }>();

export async function GET(req: Request) {
  const u = new URL(req.url);
  const symbol = u.searchParams.get("symbol") ?? "BTCUSDT";
  const interval = u.searchParams.get("interval") ?? "5m";
  try {
    instrument(symbol);
    const key = `${symbol}|${interval}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < TTL_MS) return NextResponse.json(hit.data);
    const { candles, source } = await getCandles(symbol, interval, 1000);
    const data = { ...calibrate(candles, symbol, interval), source };
    cache.set(key, { at: Date.now(), data });
    if (cache.size > 60) cache.delete(cache.keys().next().value as string);
    return NextResponse.json(data);
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Calibration failed" }, { status: 500 });
  }
}
