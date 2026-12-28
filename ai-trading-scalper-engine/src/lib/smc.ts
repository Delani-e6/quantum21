import type { Candle } from "@/lib/engine";

/**
 * Smart Money Concepts overlay — an in-house implementation of the standard ideas
 * (market structure breaks, order blocks, fair value gaps). Not LuxAlgo code.
 * Pivots are confirmed PIV bars late, so nothing here uses information from the future.
 */
export type StructEvent = { kind: "BOS" | "CHoCH"; dir: "up" | "down"; level: number; originIdx: number; breakIdx: number };
export type Zone = { kind: "OB" | "FVG"; dir: "up" | "down"; top: number; bottom: number; startIdx: number };
export type SMC = { events: StructEvent[]; zones: Zone[]; trend: "up" | "down" | "none" };

const PIV = 5;

export function computeSMC(candles: Candle[]): SMC {
  const n = candles.length;
  const out: SMC = { events: [], zones: [], trend: "none" };
  if (n < PIV * 2 + 5) return out;

  const hi = (i: number) => candles[i].h, lo = (i: number) => candles[i].l;
  let lastHigh: { i: number; p: number; crossed: boolean } | null = null;
  let lastLow: { i: number; p: number; crossed: boolean } | null = null;
  let trend = 0;
  const obs: Zone[] = [];

  for (let j = PIV * 2; j < n; j++) {
    const p = j - PIV; // pivot candidate, confirmed now that PIV bars have printed after it
    let isH = true, isL = true;
    for (let k = 1; k <= PIV; k++) {
      if (hi(p) <= hi(p - k) || hi(p) < hi(p + k)) isH = false;
      if (lo(p) >= lo(p - k) || lo(p) > lo(p + k)) isL = false;
    }
    if (isH) lastHigh = { i: p, p: hi(p), crossed: false };
    if (isL) lastLow = { i: p, p: lo(p), crossed: false };

    const close = candles[j].c;
    if (lastHigh && !lastHigh.crossed && close > lastHigh.p) {
      out.events.push({ kind: trend === -1 ? "CHoCH" : "BOS", dir: "up", level: lastHigh.p, originIdx: lastHigh.i, breakIdx: j });
      let k = lastHigh.i;
      for (let m = lastHigh.i; m < j; m++) if (lo(m) < lo(k)) k = m; // demand: lowest candle of the leg
      obs.push({ kind: "OB", dir: "up", top: hi(k), bottom: lo(k), startIdx: k });
      lastHigh.crossed = true; trend = 1;
    }
    if (lastLow && !lastLow.crossed && close < lastLow.p) {
      out.events.push({ kind: trend === 1 ? "CHoCH" : "BOS", dir: "down", level: lastLow.p, originIdx: lastLow.i, breakIdx: j });
      let k = lastLow.i;
      for (let m = lastLow.i; m < j; m++) if (hi(m) > hi(k)) k = m; // supply: highest candle of the leg
      obs.push({ kind: "OB", dir: "down", top: hi(k), bottom: lo(k), startIdx: k });
      lastLow.crossed = true; trend = -1;
    }
  }
  out.trend = trend === 1 ? "up" : trend === -1 ? "down" : "none";

  // Fair value gaps: three-candle imbalance, big enough to matter relative to recent range.
  const fvgs: Zone[] = [];
  for (let i = 2; i < n; i++) {
    let rng = 0, cnt = 0;
    for (let k = Math.max(0, i - 14); k < i; k++) { rng += hi(k) - lo(k); cnt++; }
    const min = (rng / Math.max(1, cnt)) * 0.25;
    if (lo(i) > hi(i - 2) && lo(i) - hi(i - 2) >= min && candles[i - 1].c > candles[i - 1].o) fvgs.push({ kind: "FVG", dir: "up", top: lo(i), bottom: hi(i - 2), startIdx: i - 2 });
    else if (hi(i) < lo(i - 2) && lo(i - 2) - hi(i) >= min && candles[i - 1].c < candles[i - 1].o) fvgs.push({ kind: "FVG", dir: "down", top: lo(i - 2), bottom: hi(i), startIdx: i - 2 });
  }

  // Keep only zones price has not yet mitigated, newest first, a few per side.
  const live = (z: Zone, from: number) => {
    for (let m = from; m < n; m++) {
      if (z.kind === "OB" ? (z.dir === "up" ? candles[m].c < z.bottom : candles[m].c > z.top) : (z.dir === "up" ? lo(m) <= z.bottom : hi(m) >= z.top)) return false;
    }
    return true;
  };
  const pick = (zs: Zone[], max: number) => zs.filter((z) => live(z, z.startIdx + (z.kind === "FVG" ? 3 : 1))).slice(-max);
  out.zones = [
    ...pick(obs.filter((z) => z.dir === "up"), 2), ...pick(obs.filter((z) => z.dir === "down"), 2),
    ...pick(fvgs.filter((z) => z.dir === "up"), 2), ...pick(fvgs.filter((z) => z.dir === "down"), 2),
  ];
  out.events = out.events.slice(-8);
  return out;
}

const cache = new WeakMap<Candle[], SMC>();
export function computeSMCCached(candles: Candle[]): SMC {
  let r = cache.get(candles);
  if (!r) { r = computeSMC(candles); cache.set(candles, r); }
  return r;
}
