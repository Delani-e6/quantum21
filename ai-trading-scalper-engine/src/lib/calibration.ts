import { analyze, instrument, type Candle } from "@/lib/engine";

export type GradeStats = {
  grade: string;
  signals: number; // plans issued
  filled: number; // limit entry actually touched
  wins: number; // TP2 before stop
  losses: number;
  timeouts: number;
  hitRatePct: number | null; // wins / (wins + losses)
  avgR: number | null; // net of costs, timeouts marked to close
  fillRatePct: number | null;
};
export type Calibration = {
  symbol: string;
  timeframe: string;
  bars: number;
  inSample: GradeStats[];
  outOfSample: GradeStats[];
  note: string;
};

const WARMUP = 120;
const STRIDE = 3; // evaluate every 3rd bar to bound CPU
const FILL_WINDOW = 12; // bars to wait for the pullback limit
const MAX_HOLD = 36;
const GRADES = ["A+", "A", "B", "C"];

type Acc = { signals: number; filled: number; wins: number; losses: number; timeouts: number; r: number };
const blank = (): Acc => ({ signals: 0, filled: 0, wins: 0, losses: 0, timeouts: 0, r: 0 });

function finish(map: Record<string, Acc>): GradeStats[] {
  return GRADES.map((g) => {
    const a = map[g] ?? blank();
    const decided = a.wins + a.losses;
    return {
      grade: g,
      signals: a.signals,
      filled: a.filled,
      wins: a.wins,
      losses: a.losses,
      timeouts: a.timeouts,
      hitRatePct: decided ? +((a.wins / decided) * 100).toFixed(1) : null,
      avgR: a.filled ? +(a.r / a.filled).toFixed(3) : null,
      fillRatePct: a.signals ? +((a.filled / a.signals) * 100).toFixed(1) : null,
    };
  });
}

/**
 * Walk-forward replay of the live engine. At each bar the engine sees ONLY past candles.
 * A signal fills only if price later trades back to the plan's limit; the stop is checked
 * before the target inside any bar (worst case); round-trip costs are charged in R.
 * The first 60% of signals are "in-sample", the last 40% "out-of-sample" — judge the
 * grades on out-of-sample numbers.
 */
export function calibrate(candles: Candle[], symbol: string, timeframe: string): Calibration {
  const costRate = instrument(symbol).costBps / 10000;
  const sigs: { i: number; grade: string; r: number | null; outcome: "win" | "loss" | "timeout" | "nofill" }[] = [];

  for (let i = WARMUP; i < candles.length - 2; i += STRIDE) {
    const a = analyze(candles.slice(0, i + 1), symbol, timeframe);
    if (a.bias === "NO TRADE" || !GRADES.includes(a.grade)) continue;
    const p = a.plan;
    const dir = p.side === "LONG" ? 1 : -1;
    // 1) wait for the limit to fill
    let f = -1;
    for (let k = i + 1; k <= Math.min(candles.length - 1, i + FILL_WINDOW); k++) {
      if (dir === 1 ? candles[k].l <= p.entry : candles[k].h >= p.entry) { f = k; break; }
    }
    if (f < 0) { sigs.push({ i, grade: a.grade, r: null, outcome: "nofill" }); continue; }
    // 2) manage the trade (stop first inside a bar)
    const cost = (costRate * p.entry) / p.riskDist;
    let res: { r: number; outcome: "win" | "loss" | "timeout" } | null = null;
    const end = Math.min(candles.length - 1, f + MAX_HOLD);
    for (let k = f; k <= end; k++) {
      const hitStop = dir === 1 ? candles[k].l <= p.stop : candles[k].h >= p.stop;
      if (hitStop) { res = { r: -1 - cost, outcome: "loss" }; break; }
      const hitTp = dir === 1 ? candles[k].h >= p.tp2 : candles[k].l <= p.tp2;
      if (hitTp) { res = { r: p.rr2 - cost, outcome: "win" }; break; }
    }
    if (!res) {
      if (end < f + MAX_HOLD) continue; // ran out of data — undecided, skip
      res = { r: ((candles[end].c - p.entry) * dir) / p.riskDist - cost, outcome: "timeout" };
    }
    sigs.push({ i, grade: a.grade, r: res.r, outcome: res.outcome });
  }

  const cut = Math.floor(sigs.length * 0.6);
  const acc = (list: typeof sigs) => {
    const m: Record<string, Acc> = {};
    for (const s of list) {
      const a = (m[s.grade] ??= blank());
      a.signals++;
      if (s.outcome === "nofill") continue;
      a.filled++;
      a.r += s.r ?? 0;
      if (s.outcome === "win") a.wins++;
      else if (s.outcome === "loss") a.losses++;
      else a.timeouts++;
    }
    return finish(m);
  };

  return {
    symbol,
    timeframe,
    bars: candles.length,
    inSample: acc(sigs.slice(0, cut)),
    outOfSample: acc(sigs.slice(cut)),
    note: "Walk-forward replay, no lookahead, limit-fill required, stop-first, costs included. Small samples (<30 fills) are noise.",
  };
}
