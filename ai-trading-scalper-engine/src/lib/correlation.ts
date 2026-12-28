import { instrument } from "@/lib/engine";

export type Position = { symbol: string; side: "LONG" | "SHORT"; risk: number };
export type FactorOverlap = { factor: string; symbols: string[]; risk: number };

const EQUITY = new Set(["US30", "NAS100"]);
const METALS = new Set(["PAXGUSDT", "XAGUSD"]);

/** Directional exposure of one position to shared risk factors (+1 / -1 per factor). */
export function exposures(symbol: string, side: "LONG" | "SHORT"): Record<string, number> {
  const s = side === "LONG" ? 1 : -1;
  const cat = instrument(symbol).category;
  if (cat === "crypto") return { CRYPTO: s };
  if (EQUITY.has(symbol)) return { EQUITIES: s };
  if (METALS.has(symbol)) return { METALS: s };
  if (cat === "forex" && /^[A-Z]{6}$/.test(symbol)) {
    return { [symbol.slice(0, 3)]: s, [symbol.slice(3)]: -s };
  }
  return {}; // Deriv synthetics are independent random walks
}

/**
 * Factors where the candidate trade stacks onto existing open positions in the SAME
 * direction — i.e. you'd be making the same bet twice.
 */
export function correlatedOverlap(candidate: Position, open: Position[]): FactorOverlap[] {
  const mine = exposures(candidate.symbol, candidate.side);
  const out: FactorOverlap[] = [];
  for (const [factor, dir] of Object.entries(mine)) {
    const same = open.filter((p) => p.symbol !== candidate.symbol || p.side !== candidate.side
      ? (exposures(p.symbol, p.side)[factor] ?? 0) * dir > 0
      : true);
    if (!same.length) continue;
    out.push({
      factor,
      symbols: [...new Set(same.map((p) => p.symbol))],
      risk: same.reduce((t, p) => t + p.risk, 0),
    });
  }
  return out;
}
