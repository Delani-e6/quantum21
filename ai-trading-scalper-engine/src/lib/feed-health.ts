export type Venue = "binance" | "deriv" | "yahoo";
type Rec = { ok: boolean; ms: number; at: number; error?: string };
const WINDOW = 40;
const g = globalThis as typeof globalThis & { __talonFeedHealth?: Record<Venue, Rec[]> };
const store = (g.__talonFeedHealth ??= { binance: [], deriv: [], yahoo: [] });

export function recordFeed(venue: Venue, ok: boolean, ms: number, error?: unknown) {
  const arr = store[venue];
  arr.push({ ok, ms, at: Date.now(), error: ok ? undefined : (error instanceof Error ? error.message : String(error ?? "failed")).slice(0, 140) });
  if (arr.length > WINDOW) arr.shift();
}

export type VenueStatus = "healthy" | "degraded" | "down" | "idle";
export type VenueHealth = {
  venue: Venue;
  status: VenueStatus;
  attempts: number;
  successRatePct: number | null;
  medianMs: number | null;
  lastSuccessAgoSec: number | null;
  lastError: string | null;
  lastErrorAgoSec: number | null;
};

export function feedSnapshot(now = Date.now()): VenueHealth[] {
  return (Object.keys(store) as Venue[]).map((venue) => {
    const r = store[venue];
    if (!r.length) return { venue, status: "idle", attempts: 0, successRatePct: null, medianMs: null, lastSuccessAgoSec: null, lastError: null, lastErrorAgoSec: null };
    const oks = r.filter((x) => x.ok);
    const lastOk = [...r].reverse().find((x) => x.ok);
    const lastBad = [...r].reverse().find((x) => !x.ok);
    const last5 = r.slice(-5);
    const ms = oks.map((x) => x.ms).sort((a, b) => a - b);
    const rate = (oks.length / r.length) * 100;
    const status: VenueStatus =
      last5.every((x) => !x.ok) ? "down" : rate < 90 || (lastOk && now - lastOk.at > 180_000) ? "degraded" : "healthy";
    return {
      venue,
      status,
      attempts: r.length,
      successRatePct: +rate.toFixed(0),
      medianMs: ms.length ? ms[Math.floor(ms.length / 2)] : null,
      lastSuccessAgoSec: lastOk ? Math.round((now - lastOk.at) / 1000) : null,
      lastError: lastBad?.error ?? null,
      lastErrorAgoSec: lastBad ? Math.round((now - lastBad.at) / 1000) : null,
    };
  });
}
