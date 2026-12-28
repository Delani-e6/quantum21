// Agent backtest engine: rules_json → trades → gated metrics.
// Same conventions as the desk lab: signal on close, fill next open, stops checked
// before targets, round-trip costs charged on every trade.

import { Candle, adxSeries, atrSeries, bollinger, clamp, emaSeries, instrument, rsiSeries, smaSeries, vwapSeries } from "@/lib/engine";
import { ALLOW_SIM, getCandles, simulatedCandles } from "@/lib/market";
import { CostAssumptions, StrategyRules, Thresholds } from "./types";

export type SimTrade = {
  symbol: string;
  side: "LONG" | "SHORT";
  entryTime: number;
  exitTime: number;
  entry: number;
  exit: number;
  r: number;
  costR: number;
  bars: number;
  reason: "target" | "stopped" | "time";
};

export type SplitMetrics = { trades: number; expectancyR: number; netR: number; profitFactor: number; winRatePct: number };

export type BacktestMetrics = {
  symbols: string[];
  timeframe: string;
  dataSource: string;
  sampleRange: string;
  trades: number;
  winRatePct: number;
  netR: number;
  grossR: number;
  avgCostR: number;
  expectancyR: number;
  profitFactor: number;
  maxDrawdownPct: number;
  finalEquity: number;
  tradeSharpe: number;
  sortino: number;
  maxConsecutiveLosses: number;
  avgHoldBars: number;
  avgRiskPct: number;
  longR: number;
  shortR: number;
  exits: { target: number; stopped: number; time: number };
  inSample: SplitMetrics;
  outOfSample: SplitMetrics;
};

function seriesFor(candles: Candle[], rules: StrategyRules) {
  const p = rules.params;
  const closes = candles.map((c) => c.c);
  const vols = candles.map((c) => c.v);
  const atr = atrSeries(candles, p.atrPeriod);
  return {
    closes,
    fast: emaSeries(closes, p.fastEma),
    slow: emaSeries(closes, p.slowEma),
    bias: emaSeries(closes, p.biasEma),
    rsi: rsiSeries(closes, p.rsiPeriod),
    atr,
    atrAvg: smaSeries(atr, 30),
    vwap: vwapSeries(candles),
    bb: bollinger(closes, 20, 2),
    adx: adxSeries(candles, 14).adx,
    volAvg: smaSeries(vols, 20),
  };
}

function warmupBars(rules: StrategyRules) {
  const p = rules.params;
  return Math.max(p.slowEma, p.biasEma, p.rsiPeriod, p.atrPeriod, p.lookbackBars, 30) + 3;
}

export function simulateSlice(
  candles: Candle[],
  rules: StrategyRules,
  costs: CostAssumptions,
  startIdx: number,
  endIdx: number,
  symbol: string,
): SimTrade[] {
  const p = rules.params;
  const ind = seriesFor(candles, rules);
  const trades: SimTrade[] = [];
  const roundTripBps = (costs.feesBps + costs.slippageBps) * 2;

  const inst = instrument(symbol);
  const signalAt = (i: number): "LONG" | "SHORT" | null => {
    if (i < 2 || i >= candles.length) return null;
    const c = candles[i];
    const adx = ind.adx[i];
    const volRatio = ind.volAvg[i] > 0 ? c.v / ind.volAvg[i] : 1;
    if (adx < p.minAdx || adx > p.maxAdx) return null;
    if (volRatio < p.minVolumeRatio) return null;
    // Lesson-driven guard against spike-entry bars; default cap is deliberately broad (3.2 ATR).
    const rangeAtr = ind.atr[i] > 0 ? (c.h - c.l) / ind.atr[i] : 0;
    if (p.maxSignalRangeAtr > 0 && rangeAtr > p.maxSignalRangeAtr) return null;
    // Optional session filter used by thin-session lessons; never applied to 24/7 crypto/synthetics.
    if (p.avoidThinSession && !inst.is247) {
      const hour = new Date(c.t).getUTCHours();
      if (hour < 7 || hour >= 21) return null;
    }

    if (rules.strategy === "ema_cross") {
      const crossUp = ind.fast[i - 1] <= ind.slow[i - 1] && ind.fast[i] > ind.slow[i];
      const crossDn = ind.fast[i - 1] >= ind.slow[i - 1] && ind.fast[i] < ind.slow[i];
      if (crossUp && c.c > ind.bias[i] && ind.rsi[i] >= p.rsiLongMin && ind.rsi[i] <= p.rsiLongMax && (!p.requireVwapSide || c.c > ind.vwap[i])) return "LONG";
      if (crossDn && c.c < ind.bias[i] && ind.rsi[i] >= p.rsiShortMin && ind.rsi[i] <= p.rsiShortMax && (!p.requireVwapSide || c.c < ind.vwap[i])) return "SHORT";
      return null;
    }
    if (rules.strategy === "vwap_reclaim") {
      const crossUp = ind.closes[i - 1] <= ind.vwap[i - 1] && c.c > ind.vwap[i];
      const crossDn = ind.closes[i - 1] >= ind.vwap[i - 1] && c.c < ind.vwap[i];
      if (crossUp && c.c > ind.bias[i] && ind.rsi[i] > 45 && ind.rsi[i] <= p.rsiLongMax && volRatio >= Math.max(0.8, p.minVolumeRatio)) return "LONG";
      if (crossDn && c.c < ind.bias[i] && ind.rsi[i] < 55 && ind.rsi[i] >= p.rsiShortMin && volRatio >= Math.max(0.8, p.minVolumeRatio)) return "SHORT";
      return null;
    }
    if (rules.strategy === "rsi_fade") {
      const width = ind.bb.upper[i] - ind.bb.lower[i];
      const nearLower = c.c <= ind.bb.lower[i] + width * 0.25;
      const nearUpper = c.c >= ind.bb.upper[i] - width * 0.25;
      const turnUp = ind.rsi[i - 1] < p.minRsiTurn && ind.rsi[i] >= p.minRsiTurn;
      const turnDn = ind.rsi[i - 1] > 100 - p.minRsiTurn && ind.rsi[i] <= 100 - p.minRsiTurn;
      if (turnUp && nearLower) return "LONG";
      if (turnDn && nearUpper) return "SHORT";
      return null;
    }
    // momentum_breakout
    const lookback = Math.max(5, Math.round(p.lookbackBars));
    const prior = candles.slice(Math.max(0, i - lookback), i);
    if (!prior.length) return null;
    const priorHigh = Math.max(...prior.map((x) => x.h));
    const priorLow = Math.min(...prior.map((x) => x.l));
    const expanding = ind.atrAvg[i] > 0 ? ind.atr[i] > ind.atrAvg[i] * 0.98 : true;
    if (c.c > priorHigh && c.c > ind.bias[i] && ind.rsi[i] >= 52 && ind.rsi[i] <= p.rsiLongMax && expanding && (!p.requireVwapSide || c.c > ind.vwap[i]) && volRatio >= Math.max(0.9, p.minVolumeRatio)) return "LONG";
    if (c.c < priorLow && c.c < ind.bias[i] && ind.rsi[i] <= 48 && ind.rsi[i] >= p.rsiShortMin && expanding && (!p.requireVwapSide || c.c < ind.vwap[i]) && volRatio >= Math.max(0.9, p.minVolumeRatio)) return "SHORT";
    return null;
  };

  let i = Math.max(warmupBars(rules), startIdx);
  const last = Math.min(endIdx, candles.length) - 1;
  while (i < last - 1) {
    const side = signalAt(i);
    if (!side || (rules.direction === "long" && side === "SHORT") || (rules.direction === "short" && side === "LONG")) {
      i += 1;
      continue;
    }
    const dir = side === "LONG" ? 1 : -1;
    const entry = candles[i + 1].o;
    const minRiskFrac = Math.max((roundTripBps / 10000) * 1.2, 0.0001);
    const risk = Math.max(ind.atr[i] * p.stopAtr, entry * minRiskFrac);
    const stop = entry - dir * risk;
    const target = entry + dir * risk * p.targetR;
    let exit = entry;
    let bars = 0;
    let reason: SimTrade["reason"] = "time";
    let exitTime = candles[i + 1].t;
    let closedAt = Math.min(i + 1 + p.maxHoldBars, Math.min(endIdx, candles.length)) - 1;
    for (let j = i + 1; j <= Math.min(i + p.maxHoldBars, Math.min(endIdx, candles.length) - 1); j++) {
      bars = j - i;
      exit = candles[j].c;
      exitTime = candles[j].t;
      if (dir > 0 ? candles[j].l <= stop : candles[j].h >= stop) {
        exit = stop;
        reason = "stopped";
        closedAt = j;
        break;
      }
      if (dir > 0 ? candles[j].h >= target : candles[j].l <= target) {
        exit = target;
        reason = "target";
        closedAt = j;
        break;
      }
    }
    const costAmount = entry * (roundTripBps / 10000);
    const r = ((exit - entry) * dir - costAmount) / risk;
    trades.push({ symbol, side, entryTime: candles[i + 1].t, exitTime, entry, exit, r, costR: costAmount / risk, bars, reason });
    i = Math.max(closedAt, i + 1) + 1;
  }
  return trades;
}

function basicMetrics(trades: SimTrade[]): { netR: number; profitFactor: number; winRatePct: number; expectancyR: number } {
  const n = trades.length;
  if (!n) return { netR: 0, profitFactor: 0, winRatePct: 0, expectancyR: 0 };
  const wins = trades.filter((t) => t.r > 0);
  const grossW = wins.reduce((a, t) => a + t.r, 0);
  const grossL = Math.abs(trades.filter((t) => t.r <= 0).reduce((a, t) => a + t.r, 0));
  const netR = trades.reduce((a, t) => a + t.r, 0);
  return {
    netR,
    profitFactor: grossL > 0 ? grossW / grossL : grossW > 0 ? 99 : 0,
    winRatePct: (wins.length / n) * 100,
    expectancyR: netR / n,
  };
}

function aggregate(trades: SimTrade[]): Omit<BacktestMetrics, "symbols" | "timeframe" | "dataSource" | "sampleRange" | "inSample" | "outOfSample"> {
  const sorted = [...trades].sort((a, b) => a.entryTime - b.entryTime);
  const n = sorted.length;
  const base = basicMetrics(sorted);
  let equity = 10000;
  let peak = 10000;
  let maxDD = 0;
  let streak = 0;
  let maxStreak = 0;
  for (const t of sorted) {
    equity *= 1 + t.r * 0.01;
    peak = Math.max(peak, equity);
    maxDD = Math.max(maxDD, ((peak - equity) / peak) * 100);
    streak = t.r <= 0 ? streak + 1 : 0;
    maxStreak = Math.max(maxStreak, streak);
  }
  const rs = sorted.map((t) => t.r);
  const mean = n ? rs.reduce((a, b) => a + b, 0) / n : 0;
  const variance = n > 1 ? rs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1) : 0;
  const sd = Math.sqrt(variance);
  const downside = Math.sqrt(rs.filter((r) => r < 0).reduce((a, b) => a + b * b, 0) / Math.max(1, n));
  return {
    trades: n,
    winRatePct: base.winRatePct,
    netR: base.netR,
    grossR: sorted.reduce((a, t) => a + t.r + t.costR, 0),
    avgCostR: n ? sorted.reduce((a, t) => a + t.costR, 0) / n : 0,
    expectancyR: base.expectancyR,
    profitFactor: base.profitFactor,
    maxDrawdownPct: maxDD,
    finalEquity: equity,
    tradeSharpe: sd > 0 ? mean / sd : 0,
    sortino: downside > 0 ? mean / downside : 0,
    maxConsecutiveLosses: maxStreak,
    avgHoldBars: n ? sorted.reduce((a, t) => a + t.bars, 0) / n : 0,
    avgRiskPct: 0,
    longR: sorted.filter((t) => t.side === "LONG").reduce((a, t) => a + t.r, 0),
    shortR: sorted.filter((t) => t.side === "SHORT").reduce((a, t) => a + t.r, 0),
    exits: {
      target: sorted.filter((t) => t.reason === "target").length,
      stopped: sorted.filter((t) => t.reason === "stopped").length,
      time: sorted.filter((t) => t.reason === "time").length,
    },
  };
}

export type LoadedSeries = { symbol: string; candles: Candle[]; source: string };

/** Loads candles for agent evaluation with an explicit deterministic fallback. */
export async function loadCandles(
  symbol: string,
  timeframe: string,
  limit: number,
  dataSource: "auto" | "synthetic" = "auto",
): Promise<LoadedSeries> {
  if (dataSource === "synthetic") {
    return { symbol, candles: simulatedCandles(symbol, timeframe, limit), source: "synthetic" };
  }
  try {
    const { candles, source } = await getCandles(symbol, timeframe, limit);
    return { symbol, candles, source };
  } catch (e) {
    if (!ALLOW_SIM) throw e; // never backtest on invented prices unless explicitly allowed
    return { symbol, candles: simulatedCandles(symbol, timeframe, limit), source: "synthetic_fallback" };
  }
}

export type BacktestResult = { metrics: BacktestMetrics; trades: SimTrade[] };

/** Runs one ruleset across symbols with an in-sample / out-of-sample split. */
export async function runRulesBacktest(
  symbols: string[],
  timeframe: string,
  rules: StrategyRules,
  costs: CostAssumptions,
  opts: { limit?: number; dataSource?: "auto" | "synthetic" } = {},
): Promise<BacktestResult> {
  const limit = opts.limit ?? 1000;
  const all: SimTrade[] = [];
  const isTrades: SimTrade[] = [];
  const oosTrades: SimTrade[] = [];
  const sources: string[] = [];
  let minT = Number.POSITIVE_INFINITY;
  let maxT = 0;
  let bars = 0;

  for (const symbol of symbols) {
    const loaded = await loadCandles(symbol, timeframe, limit, opts.dataSource ?? "auto");
    const candles = loaded.candles;
    sources.push(loaded.source);
    if (!candles.length) continue;
    minT = Math.min(minT, candles[0].t);
    maxT = Math.max(maxT, candles[candles.length - 1].t);
    bars += candles.length;
    const warm = warmupBars(rules);
    const split = Math.max(warm + 20, Math.floor(candles.length * 0.7));
    const full = simulateSlice(candles, rules, costs, 0, candles.length, symbol);
    all.push(...full);
    // Disjoint trade windows: IS trades are those that start before the split bar,
    // OOS trades start after it. Warmup is always derived from the full series.
    const splitTime = candles[Math.min(split, candles.length - 1)].t;
    isTrades.push(...full.filter((t) => t.entryTime < splitTime));
    oosTrades.push(...full.filter((t) => t.entryTime >= splitTime));
    void bars;
  }

  const agg = aggregate(all);
  const iso = (t: SimTrade[]): SplitMetrics => {
    const m = basicMetrics(t);
    return { trades: t.length, expectancyR: m.expectancyR, netR: m.netR, profitFactor: m.profitFactor, winRatePct: m.winRatePct };
  };
  const span = isFinite(minT) && maxT ? `${new Date(minT).toISOString().slice(0, 16).replace("T", " ")} → ${new Date(maxT).toISOString().slice(0, 16).replace("T", " ")} UTC` : "no data";
  const uniqSource = Array.from(new Set(sources));
  const metrics: BacktestMetrics = {
    ...agg,
    symbols,
    timeframe,
    dataSource: uniqSource.join("+") || "none",
    sampleRange: `${span} · ${bars} candles · ${symbols.join(",")} ${timeframe}`,
    inSample: iso(isTrades),
    outOfSample: iso(oosTrades),
  };
  return { metrics, trades: all };
}

/** Basic parameter sanity bounds — catches nonsense/overfit grids before they are scored. */
export function validateRuleParams(rules: StrategyRules): string[] {
  const p = rules.params;
  const issues: string[] = [];
  const num = (v: unknown) => typeof v === "number" && isFinite(v);
  if (!rules || !rules.strategy) issues.push("rules.strategy missing");
  if (!p || typeof p !== "object") return [...issues, "rules.params missing"];
  if (!num(p.stopAtr) || p.stopAtr < 0.4 || p.stopAtr > Math.max(0.5, p.maxStopAtr ?? 3)) issues.push(`stopAtr ${p.stopAtr} outside allowed [0.4, ${p.maxStopAtr ?? 3}]`);
  if (!num(p.targetR) || p.targetR < Math.max(0.6, p.minTargetR ?? 0.8) || p.targetR > 6) issues.push(`targetR ${p.targetR} outside allowed [${Math.max(0.6, p.minTargetR ?? 0.8)}, 6]`);
  if (!num(p.maxHoldBars) || p.maxHoldBars < 4 || p.maxHoldBars > 200) issues.push(`maxHoldBars ${p.maxHoldBars} outside [4, 200]`);
  if (!num(p.rsiPeriod) || p.rsiPeriod < 5 || p.rsiPeriod > 30) issues.push(`rsiPeriod ${p.rsiPeriod} outside [5, 30]`);
  if (!num(p.fastEma) || !num(p.slowEma) || !num(p.biasEma)) issues.push("EMA periods must be numbers");
  else {
    if (p.fastEma < 3 || p.fastEma > 30) issues.push(`fastEma ${p.fastEma} outside [3, 30]`);
    if (p.slowEma <= p.fastEma) issues.push("slowEma must be greater than fastEma");
    if (p.biasEma < 20 || p.biasEma > 200) issues.push(`biasEma ${p.biasEma} outside [20, 200]`);
  }
  if (!num(p.minAdx) || p.minAdx < 0 || p.minAdx > 60) issues.push(`minAdx ${p.minAdx} outside [0, 60]`);
  if (!num(p.maxAdx) || p.maxAdx < (p.minAdx ?? 0) || p.maxAdx > 100) issues.push("maxAdx must be within [minAdx, 100]");
  if (!num(p.minVolumeRatio) || p.minVolumeRatio < 0 || p.minVolumeRatio > 5) issues.push("minVolumeRatio outside [0, 5]");
  if (p.targetR < 0.7) issues.push("targetR below 0.7R is below realistic cost recovery");
  return issues;
}

/** Hard gates applied to every backtest before a proposal can be approved. */
export function evaluateGates(metrics: BacktestMetrics, thresholds: Thresholds, paramIssues: string[] = []): string[] {
  const reasons: string[] = [];
  for (const issue of paramIssues) reasons.push(`Parameter sanity: ${issue}`);
  if (metrics.trades < thresholds.minTrades) {
    reasons.push(`Sample size: ${metrics.trades} trades is below the ${thresholds.minTrades}-trade minimum`);
  }
  if (metrics.profitFactor < thresholds.minProfitFactor) {
    reasons.push(`Profit factor ${metrics.profitFactor.toFixed(2)} is below the ${thresholds.minProfitFactor.toFixed(2)} floor`);
  }
  if (metrics.expectancyR < thresholds.minExpectancyR) {
    reasons.push(`Expectancy ${metrics.expectancyR.toFixed(3)}R is below the ${thresholds.minExpectancyR.toFixed(2)}R floor`);
  }
  if (metrics.maxDrawdownPct > thresholds.maxDrawdownPct) {
    reasons.push(`Max drawdown ${metrics.maxDrawdownPct.toFixed(1)}% exceeds the ${thresholds.maxDrawdownPct}% cap`);
  }
  if (metrics.avgCostR > thresholds.maxAverageCostR) {
    reasons.push(`Cost drag ${metrics.avgCostR.toFixed(2)}R per trade exceeds the ${thresholds.maxAverageCostR.toFixed(2)}R cap`);
  }
  if (thresholds.minWinRatePct > 0 && metrics.winRatePct < thresholds.minWinRatePct) {
    reasons.push(`Win rate ${metrics.winRatePct.toFixed(0)}% is below the ${thresholds.minWinRatePct}% floor`);
  }
  const minOosTrades = Math.max(6, Math.ceil(thresholds.minTrades * 0.3));
  if (metrics.outOfSample.trades < minOosTrades) {
    reasons.push(`Out-of-sample sample too small: ${metrics.outOfSample.trades} trades < ${minOosTrades}`);
  }
  if (metrics.outOfSample.trades > 0 && metrics.outOfSample.expectancyR < thresholds.minOosExpectancyR) {
    reasons.push(`Out-of-sample expectancy ${metrics.outOfSample.expectancyR.toFixed(3)}R is below the ${thresholds.minOosExpectancyR.toFixed(2)}R floor`);
  }
  if (metrics.inSample.expectancyR > 0.1 && metrics.outOfSample.trades > 0 && metrics.outOfSample.expectancyR < metrics.inSample.expectancyR - 0.25) {
    reasons.push(`Likely curve-fit: in-sample ${metrics.inSample.expectancyR.toFixed(2)}R vs out-of-sample ${metrics.outOfSample.expectancyR.toFixed(2)}R`);
  }
  return reasons;
}

export function summarizeMetricsForUi(metrics: BacktestMetrics) {
  return {
    trades: metrics.trades,
    winRatePct: Number(metrics.winRatePct.toFixed(1)),
    netR: Number(metrics.netR.toFixed(2)),
    expectancyR: Number(metrics.expectancyR.toFixed(3)),
    profitFactor: Number(metrics.profitFactor.toFixed(2)),
    maxDrawdownPct: Number(metrics.maxDrawdownPct.toFixed(1)),
    avgCostR: Number(metrics.avgCostR.toFixed(2)),
    tradeSharpe: Number(metrics.tradeSharpe.toFixed(2)),
    oosExpectancyR: Number(metrics.outOfSample.expectancyR.toFixed(3)),
    oosTrades: metrics.outOfSample.trades,
    inSampleExpectancyR: Number(metrics.inSample.expectancyR.toFixed(3)),
  };
}

export function ruleCostLabel(costs: CostAssumptions) {
  return `${(costs.feesBps * 2).toFixed(1)}bps fees + ${(costs.slippageBps * 2).toFixed(1)}bps slippage round trip`;
}

export const clampCosts = (c: Partial<CostAssumptions>): CostAssumptions => ({
  feesBps: clamp(Number(c.feesBps ?? 2.5) || 0, 0, 50),
  slippageBps: clamp(Number(c.slippageBps ?? 1.5) || 0, 0, 50),
});
