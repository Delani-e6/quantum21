// TALON — deterministic, explainable scalping & analysis engine.
// Every number shown in the UI is computed here from real OHLCV candles.

export type Candle = { t: number; o: number; h: number; l: number; c: number; v: number; buy: number };
export type Side = "LONG" | "SHORT";
export type MarketCategory = "crypto" | "deriv" | "forex" | "indices";
export type MarketProvider = "binance" | "deriv" | "yahoo" | "sim";
export type FeedSource = "BINANCE" | "DERIV" | "YAHOO" | "SIM";
export type SimProfile = "normal" | "boom" | "crash" | "step";

export type Instrument = {
  symbol: string;
  label: string;
  short: string;
  name: string;
  category: MarketCategory;
  provider: MarketProvider;
  feedSymbol: string;
  /** Yahoo Finance symbol used as a real-data secondary feed (or primary for WTI). */
  yahooSymbol?: string;
  hasOrderBook: boolean;
  base: number;
  decimals: number;
  pipSize: number;
  pipUnit: "pips" | "pts" | "bps";
  /** Realistic all-in round-trip friction (spread + fees) in basis points. */
  costBps: number;
  /** Per-minute baseline return volatility used by the deterministic simulator. */
  vol: number;
  /** Normal ATR % comfort cap used by Market Regime & Risk Guard. */
  atrCapPct: number;
  simProfile?: SimProfile;
  is247?: boolean;
};

export const MARKET_CATEGORIES: { id: MarketCategory; label: string; short: string; defaultCostBps: number }[] = [
  { id: "crypto", label: "Crypto", short: "Crypto", defaultCostBps: 8 },
  { id: "deriv", label: "Deriv Synthetics", short: "Deriv", defaultCostBps: 11 },
  { id: "forex", label: "Forex Majors", short: "Forex", defaultCostBps: 1.6 },
  { id: "indices", label: "Indices & Metals", short: "Indices", defaultCostBps: 2.5 },
];

export const INSTRUMENTS: readonly Instrument[] = [
  // ---- Crypto (Binance spot public mirror · live 24/7, L2 book) ----
  { symbol: "BTCUSDT", label: "BTC/USDT", short: "BTC", name: "Bitcoin", category: "crypto", provider: "binance", feedSymbol: "BTCUSDT", yahooSymbol: "BTC-USD", hasOrderBook: true, base: 45466.86, decimals: 1, pipSize: 1, pipUnit: "bps", costBps: 8, vol: 0.0016, atrCapPct: 2.5, is247: true },
  { symbol: "ETHUSDT", label: "ETH/USDT", short: "ETH", name: "Ethereum", category: "crypto", provider: "binance", feedSymbol: "ETHUSDT", yahooSymbol: "ETH-USD", hasOrderBook: true, base: 1440.21, decimals: 2, pipSize: 0.1, pipUnit: "bps", costBps: 8, vol: 0.0021, atrCapPct: 2.8, is247: true },
  { symbol: "SOLUSDT", label: "SOL/USDT", short: "SOL", name: "Solana", category: "crypto", provider: "binance", feedSymbol: "SOLUSDT", yahooSymbol: "SOL-USD", hasOrderBook: true, base: 56.93, decimals: 3, pipSize: 0.01, pipUnit: "bps", costBps: 8, vol: 0.003, atrCapPct: 3.5, is247: true },
  { symbol: "XRPUSDT", label: "XRP/USDT", short: "XRP", name: "XRP", category: "crypto", provider: "binance", feedSymbol: "XRPUSDT", yahooSymbol: "XRP-USD", hasOrderBook: true, base: 0.7611, decimals: 4, pipSize: 0.0001, pipUnit: "bps", costBps: 8, vol: 0.0026, atrCapPct: 3.2, is247: true },
  { symbol: "BNBUSDT", label: "BNB/USDT", short: "BNB", name: "BNB", category: "crypto", provider: "binance", feedSymbol: "BNBUSDT", yahooSymbol: "BNB-USD", hasOrderBook: true, base: 436.0, decimals: 2, pipSize: 0.1, pipUnit: "bps", costBps: 8, vol: 0.0018, atrCapPct: 2.6, is247: true },
  { symbol: "DOGEUSDT", label: "DOGE/USDT", short: "DOGE", name: "Dogecoin", category: "crypto", provider: "binance", feedSymbol: "DOGEUSDT", yahooSymbol: "DOGE-USD", hasOrderBook: true, base: 0.0458, decimals: 5, pipSize: 0.00001, pipUnit: "bps", costBps: 8, vol: 0.0034, atrCapPct: 3.8, is247: true },
  { symbol: "ADAUSDT", label: "ADA/USDT", short: "ADA", name: "Cardano", category: "crypto", provider: "binance", feedSymbol: "ADAUSDT", yahooSymbol: "ADA-USD", hasOrderBook: true, base: 0.1281, decimals: 5, pipSize: 0.0001, pipUnit: "bps", costBps: 8, vol: 0.0027, atrCapPct: 3.2, is247: true },
  { symbol: "LINKUSDT", label: "LINK/USDT", short: "LINK", name: "Chainlink", category: "crypto", provider: "binance", feedSymbol: "LINKUSDT", yahooSymbol: "LINK-USD", hasOrderBook: true, base: 7.474, decimals: 4, pipSize: 0.001, pipUnit: "bps", costBps: 8, vol: 0.0029, atrCapPct: 3.4, is247: true },
  { symbol: "AVAXUSDT", label: "AVAX/USDT", short: "AVAX", name: "Avalanche", category: "crypto", provider: "binance", feedSymbol: "AVAXUSDT", yahooSymbol: "AVAX-USD", hasOrderBook: true, base: 5.944, decimals: 4, pipSize: 0.001, pipUnit: "bps", costBps: 8, vol: 0.003, atrCapPct: 3.5, is247: true },

  // ---- Deriv Synthetic Indices (Deriv Options public WS · live 24/7, no L2 book) ----
  { symbol: "R_75", label: "V75", short: "V75", name: "Volatility 75 Index", category: "deriv", provider: "deriv", feedSymbol: "R_75", hasOrderBook: false, base: 43450, decimals: 2, pipSize: 0.01, pipUnit: "bps", costBps: 12, vol: 0.0016, atrCapPct: 0.9, simProfile: "normal", is247: true },
  { symbol: "R_100", label: "V100", short: "V100", name: "Volatility 100 Index", category: "deriv", provider: "deriv", feedSymbol: "R_100", hasOrderBook: false, base: 428.2, decimals: 2, pipSize: 0.01, pipUnit: "bps", costBps: 10, vol: 0.0021, atrCapPct: 1.1, simProfile: "normal", is247: true },
  { symbol: "1HZ75V", label: "V75 (1s)", short: "V75s", name: "Volatility 75 (1s) Index", category: "deriv", provider: "deriv", feedSymbol: "1HZ75V", hasOrderBook: false, base: 2985, decimals: 2, pipSize: 0.01, pipUnit: "bps", costBps: 12, vol: 0.0017, atrCapPct: 0.9, simProfile: "normal", is247: true },
  { symbol: "1HZ100V", label: "V100 (1s)", short: "V100s", name: "Volatility 100 (1s) Index", category: "deriv", provider: "deriv", feedSymbol: "1HZ100V", hasOrderBook: false, base: 2412, decimals: 2, pipSize: 0.01, pipUnit: "bps", costBps: 11, vol: 0.0022, atrCapPct: 1.1, simProfile: "normal", is247: true },
  { symbol: "R_25", label: "V25", short: "V25", name: "Volatility 25 Index", category: "deriv", provider: "deriv", feedSymbol: "R_25", hasOrderBook: false, base: 3013, decimals: 3, pipSize: 0.01, pipUnit: "bps", costBps: 9, vol: 0.0006, atrCapPct: 0.5, simProfile: "normal", is247: true },
  { symbol: "BOOM1000", label: "BOOM 1000", short: "B1000", name: "Boom 1000 Index", category: "deriv", provider: "deriv", feedSymbol: "BOOM1000", hasOrderBook: false, base: 16218, decimals: 3, pipSize: 0.001, pipUnit: "bps", costBps: 10, vol: 0.0005, atrCapPct: 0.6, simProfile: "boom", is247: true },
  { symbol: "CRASH1000", label: "CRASH 1000", short: "C1000", name: "Crash 1000 Index", category: "deriv", provider: "deriv", feedSymbol: "CRASH1000", hasOrderBook: false, base: 5648, decimals: 3, pipSize: 0.001, pipUnit: "bps", costBps: 10, vol: 0.0005, atrCapPct: 0.6, simProfile: "crash", is247: true },
  { symbol: "BOOM500", label: "BOOM 500", short: "B500", name: "Boom 500 Index", category: "deriv", provider: "deriv", feedSymbol: "BOOM500", hasOrderBook: false, base: 6393, decimals: 3, pipSize: 0.001, pipUnit: "bps", costBps: 10, vol: 0.0007, atrCapPct: 0.6, simProfile: "boom", is247: true },
  { symbol: "CRASH500", label: "CRASH 500", short: "C500", name: "Crash 500 Index", category: "deriv", provider: "deriv", feedSymbol: "CRASH500", hasOrderBook: false, base: 3033, decimals: 3, pipSize: 0.001, pipUnit: "bps", costBps: 10, vol: 0.0007, atrCapPct: 0.6, simProfile: "crash", is247: true },
  { symbol: "stpRNG", label: "STEP", short: "STEP", name: "Step Index", category: "deriv", provider: "deriv", feedSymbol: "stpRNG", hasOrderBook: false, base: 7272, decimals: 1, pipSize: 0.1, pipUnit: "bps", costBps: 6, vol: 0.0003, atrCapPct: 0.35, simProfile: "step", is247: true },

  // ---- Forex Majors (Deriv frx* primary · Yahoo FX secondary) ----
  { symbol: "EURUSD", label: "EUR/USD", short: "EURUSD", name: "Euro / US Dollar", category: "forex", provider: "deriv", feedSymbol: "frxEURUSD", yahooSymbol: "EURUSD=X", hasOrderBook: false, base: 1.0708, decimals: 5, pipSize: 0.0001, pipUnit: "pips", costBps: 1.2, vol: 0.00032, atrCapPct: 0.25 },
  { symbol: "GBPUSD", label: "GBP/USD", short: "GBPUSD", name: "British Pound / US Dollar", category: "forex", provider: "deriv", feedSymbol: "frxGBPUSD", yahooSymbol: "GBPUSD=X", hasOrderBook: false, base: 1.2766, decimals: 5, pipSize: 0.0001, pipUnit: "pips", costBps: 1.6, vol: 0.00038, atrCapPct: 0.3 },
  { symbol: "USDJPY", label: "USD/JPY", short: "USDJPY", name: "US Dollar / Japanese Yen", category: "forex", provider: "deriv", feedSymbol: "frxUSDJPY", yahooSymbol: "USDJPY=X", hasOrderBook: false, base: 161.29, decimals: 3, pipSize: 0.01, pipUnit: "pips", costBps: 1.4, vol: 0.0004, atrCapPct: 0.3 },
  { symbol: "GBPJPY", label: "GBP/JPY", short: "GBPJPY", name: "British Pound / Japanese Yen", category: "forex", provider: "deriv", feedSymbol: "frxGBPJPY", yahooSymbol: "GBPJPY=X", hasOrderBook: false, base: 205.9, decimals: 3, pipSize: 0.01, pipUnit: "pips", costBps: 2.4, vol: 0.0005, atrCapPct: 0.4 },
  { symbol: "USDCAD", label: "USD/CAD", short: "USDCAD", name: "US Dollar / Canadian Dollar", category: "forex", provider: "deriv", feedSymbol: "frxUSDCAD", yahooSymbol: "USDCAD=X", hasOrderBook: false, base: 1.4447, decimals: 5, pipSize: 0.0001, pipUnit: "pips", costBps: 1.8, vol: 0.00034, atrCapPct: 0.25 },

  // ---- Major Indices & Commodities ----
  { symbol: "PAXGUSDT", label: "XAU/USD", short: "XAU", name: "Gold · PAXG proxy", category: "indices", provider: "binance", feedSymbol: "PAXGUSDT", yahooSymbol: "GC=F", hasOrderBook: true, base: 3660.81, decimals: 2, pipSize: 0.1, pipUnit: "pts", costBps: 8, vol: 0.0007, atrCapPct: 0.8, is247: true },
  { symbol: "XAGUSD", label: "XAG/USD", short: "XAG", name: "Silver / US Dollar", category: "indices", provider: "deriv", feedSymbol: "frxXAGUSD", yahooSymbol: "SI=F", hasOrderBook: false, base: 43.37, decimals: 4, pipSize: 0.001, pipUnit: "pts", costBps: 7, vol: 0.001, atrCapPct: 0.9 },
  { symbol: "US30", label: "US30", short: "US30", name: "Wall Street 30 (Dow)", category: "indices", provider: "deriv", feedSymbol: "OTC_DJI", yahooSymbol: "^DJI", hasOrderBook: false, base: 48101, decimals: 2, pipSize: 1, pipUnit: "pts", costBps: 1.4, vol: 0.00068, atrCapPct: 0.45 },
  { symbol: "NAS100", label: "NAS100", short: "NAS100", name: "US Tech 100 (Nasdaq)", category: "indices", provider: "deriv", feedSymbol: "OTC_NDX", yahooSymbol: "^NDX", hasOrderBook: false, base: 26632, decimals: 1, pipSize: 1, pipUnit: "pts", costBps: 1.6, vol: 0.0009, atrCapPct: 0.55 },
  { symbol: "SPX500", label: "SPX500", short: "SPX500", name: "US 500 (S&P 500)", category: "indices", provider: "deriv", feedSymbol: "OTC_SPC", yahooSymbol: "^GSPC", hasOrderBook: false, base: 7039, decimals: 1, pipSize: 1, pipUnit: "pts", costBps: 1.2, vol: 0.0007, atrCapPct: 0.45 },
  { symbol: "USOIL", label: "USOIL", short: "OIL", name: "WTI Crude Oil", category: "indices", provider: "yahoo", feedSymbol: "CL=F", yahooSymbol: "CL=F", hasOrderBook: false, base: 80.32, decimals: 2, pipSize: 0.01, pipUnit: "pts", costBps: 5.5, vol: 0.0012, atrCapPct: 0.9 },
];

export const DERIV_GRANULARITY: Record<string, number> = {
  "1m": 60,
  "3m": 180,
  "5m": 300,
  "15m": 900,
  "1h": 3600,
  "4h": 14400,
};

export const TIMEFRAMES = [
  { id: "1m", label: "1m", minutes: 1, role: "Execution" },
  { id: "3m", label: "3m", minutes: 3, role: "Execution" },
  { id: "5m", label: "5m", minutes: 5, role: "Scalp bias" },
  { id: "15m", label: "15m", minutes: 15, role: "Structure" },
  { id: "1h", label: "1H", minutes: 60, role: "HTF filter" },
  { id: "4h", label: "4H", minutes: 240, role: "HTF filter" },
] as const;

export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
export const last = <T,>(a: T[]) => a[a.length - 1];

export function resolveSymbol(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) return "BTCUSDT";
  const needle = raw.trim().toLowerCase();
  const hit = INSTRUMENTS.find((i) => i.symbol.toLowerCase() === needle || i.feedSymbol.toLowerCase() === needle);
  return hit ? hit.symbol : "BTCUSDT";
}

export function instrument(symbol: string): Instrument {
  const needle = symbol.toLowerCase();
  return INSTRUMENTS.find((i) => i.symbol === symbol || i.symbol.toLowerCase() === needle || i.feedSymbol.toLowerCase() === needle) ?? INSTRUMENTS[0];
}

export function isMarketCategory(v: unknown): v is MarketCategory {
  return v === "crypto" || v === "deriv" || v === "forex" || v === "indices";
}

export function categoryLabel(cat: MarketCategory | "all", short = false): string {
  if (cat === "all") return "All";
  const found = MARKET_CATEGORIES.find((c) => c.id === cat);
  return found ? (short ? found.short : found.label) : cat;
}

export function decimalsFor(p: number, symbolOrDecimals?: string | number): number {
  if (typeof symbolOrDecimals === "number" && Number.isInteger(symbolOrDecimals) && symbolOrDecimals >= 0) {
    return symbolOrDecimals;
  }
  if (typeof symbolOrDecimals === "string" && symbolOrDecimals) {
    const hit = INSTRUMENTS.find((i) => i.symbol === symbolOrDecimals || i.feedSymbol === symbolOrDecimals);
    if (hit) return hit.decimals;
  }
  if (!isFinite(p) || p === 0) return 2;
  if (p >= 1000) return 1;
  if (p >= 100) return 2;
  if (p >= 10) return 3;
  if (p >= 1) return 4;
  return 5;
}

export function fmtPrice(p: number | null | undefined, symbolOrDecimals?: string | number): string {
  if (p === null || p === undefined || !isFinite(p)) return "—";
  const d = decimalsFor(p, symbolOrDecimals);
  return p.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
}

export function fmtUsd(p: number) {
  const a = Math.abs(p);
  const s = p < 0 ? "−$" : "$";
  if (a >= 1_000_000) return `${s}${(a / 1_000_000).toFixed(2)}M`;
  if (a >= 10_000) return `${s}${a.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  return `${s}${a.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export const fmtPct = (p: number, d = 2) => `${p > 0 ? "+" : p < 0 ? "−" : ""}${Math.abs(p).toFixed(d)}%`;

/** All-in round-trip spread/fee cost as a decimal fraction of notional. */
export function roundTripCostRate(symbol: string, overrideBps?: number): number {
  const bps = typeof overrideBps === "number" && isFinite(overrideBps) && overrideBps >= 0 ? overrideBps : instrument(symbol).costBps;
  return bps / 10000;
}

export function formatSpreadCost(symbol: string, price?: number, overrideBps?: number): string {
  const inst = instrument(symbol);
  const bps = typeof overrideBps === "number" && isFinite(overrideBps) && overrideBps >= 0 ? overrideBps : inst.costBps;
  const px = price && isFinite(price) ? price : inst.base;
  if (inst.pipUnit === "pips") {
    const pips = (px * (bps / 10000)) / inst.pipSize;
    return `~${pips.toFixed(1)} pips (${bps} bps)`;
  }
  if (inst.pipUnit === "pts") {
    const pts = (px * (bps / 10000)) / inst.pipSize;
    return `~${pts >= 10 ? pts.toFixed(0) : pts.toFixed(1)} pts (${bps} bps)`;
  }
  return `${bps} bps`;
}

export function isLiveFeed(source?: string | null): boolean {
  return source === "BINANCE" || source === "DERIV" || source === "YAHOO" || source === "LIVE";
}

export function feedBadgeLabel(source?: string | null): string {
  if (source === "BINANCE" || source === "LIVE") return "BINANCE";
  if (source === "DERIV") return "DERIV WS";
  if (source === "YAHOO") return "YAHOO";
  if (source === "SIM") return "SIM FEED";
  return "CONNECTING";
}

/** Close Location Value in [-1, 1] used to estimate delta when no centralized L2 tape exists. */
export function candleClv(c: Pick<Candle, "o" | "h" | "l" | "c">): number {
  const range = c.h - c.l;
  if (range > 1e-12) return clamp((2 * c.c - c.h - c.l) / range, -1, 1);
  return c.c > c.o ? 0.2 : c.c < c.o ? -0.2 : 0;
}

// ---------- Indicator series ----------
export function emaSeries(values: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out: number[] = [];
  let e = values[0] ?? 0;
  values.forEach((v, i) => { e = i === 0 ? v : v * k + e * (1 - k); out.push(e); });
  return out;
}
export function smaSeries(values: number[], period: number): number[] {
  return values.map((_, i) => {
    const s = values.slice(Math.max(0, i - period + 1), i + 1);
    return s.reduce((a, b) => a + b, 0) / s.length;
  });
}
export function rsiSeries(closes: number[], period = 14): number[] {
  const out = new Array(closes.length).fill(50);
  if (closes.length < period + 2) return out;
  let gain = 0, loss = 0;
  for (let i = 1; i <= period; i++) { const d = closes[i] - closes[i - 1]; if (d > 0) gain += d; else loss -= d; }
  gain /= period; loss /= period;
  out[period] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    gain = (gain * (period - 1) + Math.max(0, d)) / period;
    loss = (loss * (period - 1) + Math.max(0, -d)) / period;
    out[i] = loss === 0 ? 100 : gain === 0 ? 0 : 100 - 100 / (1 + gain / loss);
  }
  for (let i = 0; i < period; i++) out[i] = out[period];
  return out;
}
export function atrSeries(c: Candle[], period = 14): number[] {
  const tr = c.map((x, i) => i === 0 ? x.h - x.l : Math.max(x.h - x.l, Math.abs(x.h - c[i - 1].c), Math.abs(x.l - c[i - 1].c)));
  const out: number[] = [];
  let a = tr[0] || 1;
  tr.forEach((v, i) => { a = i === 0 ? v : (a * (period - 1) + v) / period; out.push(a || 1); });
  return out;
}
export function vwapSeries(c: Candle[]): number[] {
  // Session VWAP, reset at UTC midnight. Just after midnight we anchor to a
  // rolling window instead, otherwise the line is meaningless for ~30 bars.
  const lastT = last(c)?.t ?? 0;
  const dayStart = c.findIndex((x) => new Date(x.t).getUTCDate() === new Date(lastT).getUTCDate() && new Date(x.t).getUTCMonth() === new Date(lastT).getUTCMonth());
  const anchor = dayStart >= 0 && c.length - dayStart >= 30 ? dayStart : Math.max(0, c.length - 160);
  const out = new Array(c.length).fill(c[0]?.c ?? 0);
  let pv = 0, vol = 0, curDay = -1;
  c.forEach((x, i) => {
    const d = new Date(x.t).getUTCDate();
    if (i < anchor && d !== curDay) { pv = 0; vol = 0; curDay = d; }
    if (i === anchor) { pv = 0; vol = 0; }
    const tp = (x.h + x.l + x.c) / 3;
    pv += tp * x.v; vol += x.v;
    out[i] = vol ? pv / vol : x.c;
  });
  return out;
}
export function bollinger(closes: number[], period = 20, mult = 2) {
  const mid = smaSeries(closes, period);
  const upper: number[] = [], lower: number[] = [];
  closes.forEach((_, i) => {
    const s = closes.slice(Math.max(0, i - period + 1), i + 1);
    const sd = Math.sqrt(s.reduce((a, b) => a + (b - mid[i]) ** 2, 0) / s.length);
    upper.push(mid[i] + mult * sd); lower.push(mid[i] - mult * sd);
  });
  return { mid, upper, lower };
}
export function macdSeries(closes: number[]) {
  const fast = emaSeries(closes, 12), slow = emaSeries(closes, 26);
  const line = closes.map((_, i) => fast[i] - slow[i]);
  const signal = emaSeries(line, 9);
  const hist = line.map((v, i) => v - signal[i]);
  return { line, signal, hist };
}
function adxCalc(c: Candle[], period = 14) {
  const atr = atrSeries(c, period);
  const plus: number[] = [0], minus: number[] = [0];
  for (let i = 1; i < c.length; i++) {
    const up = c[i].h - c[i - 1].h, dn = c[i - 1].l - c[i].l;
    plus.push(up > dn && up > 0 ? up : 0);
    minus.push(dn > up && dn > 0 ? dn : 0);
  }
  const smooth = (arr: number[]) => { const o: number[] = []; let s = arr[0]; arr.forEach((v, i) => { s = i === 0 ? v : (s * (period - 1) + v) / period; o.push(s); }); return o; };
  const sp = smooth(plus), sm = smooth(minus);
  const plusDI = c.map((_, i) => (atr[i] ? (sp[i] / atr[i]) * 100 : 0));
  const minusDI = c.map((_, i) => (atr[i] ? (sm[i] / atr[i]) * 100 : 0));
  const dx = c.map((_, i) => { const s = plusDI[i] + minusDI[i]; return s ? (Math.abs(plusDI[i] - minusDI[i]) / s) * 100 : 0; });
  return { adx: smooth(dx), plusDI, minusDI };
}
function stochastic(c: Candle[], period = 14) {
  const k = c.map((x, i) => {
    const w = c.slice(Math.max(0, i - period + 1), i + 1);
    const hi = Math.max(...w.map((y) => y.h)), lo = Math.min(...w.map((y) => y.l));
    return hi === lo ? 50 : ((x.c - lo) / (hi - lo)) * 100;
  });
  return { k, d: smaSeries(k, 3) };
}

export type Swing = { i: number; t: number; price: number; kind: "H" | "L" };
export function swings(c: Candle[], strength = 3): Swing[] {
  const out: Swing[] = [];
  for (let i = strength; i < c.length - strength; i++) {
    const w = c.slice(i - strength, i + strength + 1);
    if (c[i].h === Math.max(...w.map((x) => x.h))) out.push({ i, t: c[i].t, price: c[i].h, kind: "H" });
    else if (c[i].l === Math.min(...w.map((x) => x.l))) out.push({ i, t: c[i].t, price: c[i].l, kind: "L" });
  }
  return out;
}

export type Level = { price: number; touches: number; distanceAtr: number };
function levels(c: Candle[], price: number, atr: number): { supports: Level[]; resistances: Level[] } {
  const pts = swings(c.slice(-220), 3);
  const clusters: { price: number; touches: number }[] = [];
  for (const p of pts) {
    const found = clusters.find((x) => Math.abs(x.price - p.price) < atr * 0.35);
    if (found) { found.price = (found.price * found.touches + p.price) / (found.touches + 1); found.touches++; }
    else clusters.push({ price: p.price, touches: 1 });
  }
  // also anchor to recent range extremes — traders watch them even on 1 touch
  const recent = c.slice(-120);
  [Math.max(...recent.map((x) => x.h)), Math.min(...recent.map((x) => x.l))].forEach((p) => {
    if (!clusters.some((x) => Math.abs(x.price - p) < atr * 0.35)) clusters.push({ price: p, touches: 1 });
  });
  const mk = (arr: typeof clusters) => arr.map((x) => ({ ...x, distanceAtr: Math.abs(x.price - price) / atr }));
  return {
    supports: mk(clusters.filter((x) => x.price < price - atr * 0.08).sort((a, b) => b.price - a.price)).slice(0, 4),
    resistances: mk(clusters.filter((x) => x.price > price + atr * 0.08).sort((a, b) => a.price - b.price)).slice(0, 4),
  };
}

export function sessionInfo(now = new Date(), symbol?: string) {
  const inst = symbol ? instrument(symbol) : undefined;
  if (inst?.category === "deriv") {
    return {
      name: "Synthetic · 24/7 RNG",
      quality: "Prime",
      note: "Algorithmic Deriv index — continuous 24/7 liquidity with zero macro-news gaps. Volatility is governed by the index specification.",
    };
  }
  const day = now.getUTCDay();
  const h = now.getUTCHours() + now.getUTCMinutes() / 60;
  if (inst && !inst.is247 && (day === 6 || (day === 5 && h >= 22) || (day === 0 && h < 22))) {
    return {
      name: "Weekend · Closed",
      quality: "Thin",
      note: "Traditional FX/index venues are closed for the weekend. Spreads widen into the Sunday open — switch to Crypto or Deriv synthetics for live action.",
    };
  }
  if (h >= 13.5 && h < 16.5) return { name: "London / New York overlap", quality: "Prime", note: "Deepest liquidity of the day. Breakouts follow through more often; slippage is at its lowest." };
  if (h >= 8 && h < 13.5) return { name: "London session", quality: "Good", note: "London is driving. Expect clean directional legs out of the Asian range." };
  if (h >= 16.5 && h < 21) return { name: "New York session", quality: "Good", note: "US flow in control. Watch for reversals into the equity close." };
  if (h >= 21 || h < 0.5) return { name: "Late / rollover", quality: "Thin", note: "Liquidity is draining. Spreads widen and stops get clipped on noise — halve size or stand down." };
  return { name: "Asian session", quality: "Quiet", note: "Range-bound drift is the norm. Fade the edges, don't marry breakouts." };
}

function patternOf(c: Candle[]) {
  const a = c[c.length - 2], b = last(c);
  if (!a || !b) return { name: "No clear trigger", score: 0, detail: "Not enough bars to read a trigger candle." };
  const body = Math.abs(b.c - b.o), range = Math.max(b.h - b.l, 1e-9);
  const upWick = b.h - Math.max(b.o, b.c), dnWick = Math.min(b.o, b.c) - b.l;
  const prevBody = Math.abs(a.c - a.o);
  if (b.c > b.o && a.c < a.o && body > prevBody * 1.1 && b.c >= a.o) return { name: "Bullish engulfing", score: 78, detail: "Buyers swallowed the entire previous body. A real trigger, not a wick." };
  if (b.c < b.o && a.c > a.o && body > prevBody * 1.1 && b.c <= a.o) return { name: "Bearish engulfing", score: -78, detail: "Sellers swallowed the entire previous body. A real trigger, not a wick." };
  if (dnWick > body * 2 && dnWick > range * 0.45) return { name: "Bullish pin bar", score: 62, detail: "Long lower wick — the dip was bought aggressively before the close." };
  if (upWick > body * 2 && upWick > range * 0.45) return { name: "Bearish pin bar", score: -62, detail: "Long upper wick — the push up was sold into before the close." };
  if (b.h < a.h && b.l > a.l) return { name: "Inside bar", score: 0, detail: "Compression inside the prior range. Trade the break, not the middle." };
  if (body < range * 0.18) return { name: "Doji / indecision", score: b.c >= b.o ? 8 : -8, detail: "Neither side won the bar. Wait for somebody to actually commit." };
  if (body > range * 0.72 && b.c > b.o) return { name: "Strong bullish body", score: 55, detail: "Close near the high with almost no upper wick — buyers still in control at the bell." };
  if (body > range * 0.72 && b.c < b.o) return { name: "Strong bearish body", score: -55, detail: "Close near the low with almost no lower wick — sellers still in control at the bell." };
  const dir = b.c >= b.o ? 1 : -1;
  return { name: dir > 0 ? "Ordinary up bar" : "Ordinary down bar", score: dir * 22, detail: "Nothing special in the candle itself. The levels have to do the heavy lifting." };
}

export type Component = { key: string; name: string; score: number; weight: number; detail: string; reading: string };
export type Analysis = ReturnType<typeof analyze>;

export function analyze(cIn: Candle[], symbol: string, timeframe: string) {
  const inst = instrument(symbol);
  const isProxyFlow = !inst.hasOrderBook;
  const fp = (p: number | null | undefined) => fmtPrice(p, inst.decimals);
  const c = cIn.length > 40 ? cIn : [...cIn, ...cIn];
  const closes = c.map((x) => x.c);
  const price = last(closes);
  const ema9s = emaSeries(closes, 9), ema21s = emaSeries(closes, 21), ema50s = emaSeries(closes, 50);
  const rsiS = rsiSeries(closes), atrS = atrSeries(c), vwapS = vwapSeries(c);
  const bb = bollinger(closes), macd = macdSeries(closes), adxO = adxCalc(c), stoch = stochastic(c);
  const atrFloor = inst.category === "forex" ? price * 0.00004 : price * 0.00012;
  const atr = Math.max(last(atrS), atrFloor);
  const ema9 = last(ema9s), ema21 = last(ema21s), ema50 = last(ema50s), vwap = last(vwapS), rsi = last(rsiS);
  const adx = last(adxO.adx), plusDI = last(adxO.plusDI), minusDI = last(adxO.minusDI);
  const volSma = smaSeries(c.map((x) => x.v), 20);
  const volumeRatio = last(c).v / (volSma[volSma.length - 2] || last(volSma) || 1);
  // Non-Binance markets lack a centralized L2 tape, so estimate delta via
  // Close Location Value (CLV) × tick volume instead of fabricating order-book depth.
  const effDelta = (x: Candle) => (isProxyFlow ? candleClv(x) * Math.max(x.v, 1e-6) : 2 * x.buy - x.v);
  const recent = c.slice(-12);
  const totVol = recent.reduce((a, x) => a + Math.max(x.v, 1e-6), 0) || 1;
  const netDelta = recent.reduce((a, x) => a + effDelta(x), 0);
  const deltaPct = clamp((netDelta / totVol) * 100, -100, 100); // -100..100 imbalance
  const cvd = c.reduce<number[]>((acc, x, i) => { acc.push((acc[i - 1] ?? 0) + effDelta(x)); return acc; }, []);
  const cvdSlope = (last(cvd) - cvd[Math.max(0, cvd.length - 16)]) / (totVol || 1);
  const proxyBars = recent.map((x) => {
    const clv = isProxyFlow ? candleClv(x) : clamp((2 * x.buy - x.v) / Math.max(x.v, 1e-9), -1, 1);
    return { t: x.t, clv, vol: x.v, delta: effDelta(x) };
  });
  const roc10 = (price - c[Math.max(0, c.length - 11)].c) / atr;
  const bbUpper = last(bb.upper), bbLower = last(bb.lower);
  const bbPctB = bbUpper === bbLower ? 0.5 : (price - bbLower) / (bbUpper - bbLower);
  const bbWidth = (bbUpper - bbLower) / price;
  const bbWidthHist = c.slice(-80).map((_, j) => { const i = c.length - 80 + j; return i >= 0 ? (bb.upper[i] - bb.lower[i]) / closes[i] : bbWidth; }).sort((a, b) => a - b);
  const squeeze = bbWidth <= (bbWidthHist[Math.floor(bbWidthHist.length * 0.25)] ?? bbWidth);
  const pat = patternOf(c);
  const lev = levels(c, price, atr);
  const sw = swings(c, 3);
  const highs = sw.filter((s) => s.kind === "H"), lows = sw.filter((s) => s.kind === "L");
  const h1 = highs[highs.length - 1], h2 = highs[highs.length - 2], l1 = lows[lows.length - 1], l2 = lows[lows.length - 2];
  const hh = !!(h1 && h2 && h1.price > h2.price), hl = !!(l1 && l2 && l1.price > l2.price);
  const lh = !!(h1 && h2 && h1.price < h2.price), ll = !!(l1 && l2 && l1.price < l2.price);
  const bosUp = !!(h1 && price > h1.price + atr * 0.05 && h1.i > c.length - 45);
  const bosDn = !!(l1 && price < l1.price - atr * 0.05 && l1.i > c.length - 45);
  let structureScore = (hh ? 30 : lh ? -30 : 0) + (hl ? 30 : ll ? -30 : 0) + (bosUp ? 35 : bosDn ? -35 : 0);
  structureScore = clamp(structureScore, -100, 100);
  const structureLabel = bosUp ? "Bullish break of structure" : bosDn ? "Bearish break of structure" : hh && hl ? "Uptrend · HH / HL" : lh && ll ? "Downtrend · LH / LL" : hh && ll ? "Expanding range" : "Compressing / sideways";
  const structureDetail = bosUp ? `Price closed through the last swing high at ${fp(h1.price)}. That high is now the line bulls must defend on a retest.`
    : bosDn ? `Price closed through the last swing low at ${fp(l1.price)}. That low is now the ceiling on any bounce.`
    : hh && hl ? "Each push makes a higher high and buyers step in earlier on dips. Shorting this needs a very good reason."
    : lh && ll ? "Rallies keep stalling lower and lows keep giving way. Catching this knife needs a very good reason."
    : "Swings aren't stair-stepping in either direction. The middle of this range is where accounts go to die.";

  const vwapDist = (price - vwap) / atr;
  const trendScore = clamp(
    clamp((price - ema21) / atr, -2.2, 2.2) * 24 +
    clamp((ema9 - ema21) / atr, -1.6, 1.6) * 20 +
    clamp((ema21 - ema50) / atr, -1.6, 1.6) * 14 +
    clamp((ema21 - ema21s[Math.max(0, ema21s.length - 6)]) / atr, -1.4, 1.4) * 16, -100, 100);
  const momentumScore = clamp((rsi - 50) * 2.4 + clamp(last(macd.hist) / atr, -1, 1) * 34 + clamp(roc10, -3, 3) * 9 + (last(stoch.k) - 50) * 0.28, -100, 100);
  const rawFlow = deltaPct * (isProxyFlow ? 1.55 : 2.6) + clamp(cvdSlope, -1.4, 1.4) * (isProxyFlow ? 24 : 34) + (volumeRatio > 1.25 ? Math.sign(last(c).c - last(c).o) * 14 : 0);
  const flowScore = clamp(rawFlow, -100, 100);
  // Location rewards being on the right side of VWAP, then punishes chasing it.
  const locationScore = clamp(Math.tanh(vwapDist * 0.9) * 78 - (Math.abs(vwapDist) > 2 ? Math.sign(vwapDist) * (Math.abs(vwapDist) - 2) * 26 : 0) + (bbPctB - 0.5) * 30, -100, 100);
  const expansion = clamp((atr / (atrS[Math.max(0, atrS.length - 30)] || atr) - 1) * 160, -45, 60);
  const volScore = clamp(Math.sign(roc10 || trendScore) * (28 + expansion) + (adx > 25 ? Math.sign(plusDI - minusDI) * 26 : 0), -100, 100);

  const components: Component[] = [
    { key: "trend", name: "Trend & EMA stack", weight: 22, score: Math.round(trendScore), reading: `9 / 21 / 50 · ${ema9 > ema21 && ema21 > ema50 ? "stacked up" : ema9 < ema21 && ema21 < ema50 ? "stacked down" : "tangled"}`, detail: `Price is ${Math.abs((price - ema21) / atr).toFixed(2)} ATR ${price >= ema21 ? "above" : "below"} the 21 EMA (${fp(ema21)}), and the 21 is ${ema21 >= ema21s[Math.max(0, ema21s.length - 6)] ? "rising" : "falling"} over the last five bars.` },
    { key: "momentum", name: "Momentum", weight: 18, score: Math.round(momentumScore), reading: `RSI ${rsi.toFixed(0)} · MACD ${last(macd.hist) >= 0 ? "+" : "−"}`, detail: `RSI ${rsi.toFixed(1)} and ${rsi >= rsiS[Math.max(0, rsiS.length - 4)] ? "climbing" : "rolling over"}, MACD histogram ${last(macd.hist) >= 0 ? "positive" : "negative"}, last 10 bars travelled ${Math.abs(roc10).toFixed(1)} ATR ${roc10 >= 0 ? "up" : "down"}.` },
    { key: "structure", name: "Market structure", weight: 16, score: Math.round(structureScore), reading: structureLabel, detail: structureDetail },
    {
      key: "flow",
      name: isProxyFlow ? "Order flow · proxy delta" : "Order flow · taker delta",
      weight: 14,
      score: Math.round(flowScore),
      reading: `${deltaPct >= 0 ? "+" : "−"}${Math.abs(deltaPct).toFixed(0)}% ${isProxyFlow ? "CLV proxy" : deltaPct >= 0 ? "buy delta" : "sell delta"}`,
      detail: isProxyFlow
        ? `No centralized L2 book exists for ${inst.name}. Proxy delta is computed from Close Location Value × tick volume over the last 12 bars (${(50 + Math.abs(deltaPct) / 2).toFixed(0)}% estimated ${deltaPct >= 0 ? "buy" : "sell"} pressure); cumulative proxy delta is ${cvdSlope >= 0 ? "rising" : "falling"}. Tick activity is ${volumeRatio.toFixed(2)}× its 20-bar average.`
        : `Aggressive ${deltaPct >= 0 ? "buyers" : "sellers"} took ${(50 + Math.abs(deltaPct) / 2).toFixed(0)}% of volume over the last 12 bars; cumulative delta is ${cvdSlope >= 0 ? "rising" : "falling"}. Volume is ${volumeRatio.toFixed(2)}× its 20-bar average.`,
    },
    { key: "location", name: "VWAP & location", weight: 12, score: Math.round(locationScore), reading: `${Math.abs(vwapDist).toFixed(2)} ATR ${vwapDist >= 0 ? "over" : "under"} VWAP`, detail: `Session VWAP sits at ${fp(vwap)}. ${Math.abs(vwapDist) > 2 ? "Price is stretched a long way from the average traded price — chasing here is paying retail for somebody else's move." : Math.abs(vwapDist) < 0.35 ? "Price is sitting right on VWAP, which is exactly where scalps are won or lost." : "Distance from VWAP is workable; there's room for the move without it being a chase."}` },
    { key: "trigger", name: "Candle trigger", weight: 10, score: pat.score, reading: pat.name, detail: pat.detail },
    { key: "volatility", name: "Volatility regime", weight: 8, score: Math.round(volScore), reading: `ADX ${adx.toFixed(0)} · ATR ${((atr / price) * 100).toFixed(2)}%`, detail: adx >= 27 ? `ADX ${adx.toFixed(0)} says this is a real trend, not noise. Pullbacks are for joining, not fading.` : adx >= 18 ? `ADX ${adx.toFixed(0)} — a trend is trying to form.${squeeze ? " Bollinger bands are squeezed too, so the next expansion bar matters a lot." : ""}` : `ADX ${adx.toFixed(0)} — no trend worth the name. Breakout scalps fail here; range edges are the only honest trades.` },
  ];

  const score = Math.round(components.reduce((a, x) => a + (x.score * x.weight) / 100, 0));
  const lean: Side = score >= 0 ? "LONG" : "SHORT";
  const agreeing = components.filter((x) => Math.sign(x.score) === Math.sign(score) && Math.abs(x.score) > 12).length;
  const extended = Math.abs(vwapDist) > 2.1 || (lean === "LONG" ? rsi > 76 : rsi < 24);
  let confidence = 32 + Math.abs(score) * 0.62 + agreeing * 2.0 - (extended ? 9 : 0) - (adx < 15 ? 6 : 0);
  confidence = Math.round(clamp(confidence, 18, 93));
  let bias: Side | "NO TRADE" = confidence >= 57 && Math.abs(score) >= 15 ? lean : "NO TRADE";
  let grade = bias === "NO TRADE" ? "—" : confidence >= 83 ? "A+" : confidence >= 75 ? "A" : confidence >= 67 ? "B" : "C";
  const regime = adx >= 27 ? (plusDI >= minusDI ? "Strong uptrend" : "Strong downtrend") : adx >= 18 ? "Developing trend" : squeeze ? "Squeeze · coiled" : "Range / chop";
  const sess = sessionInfo(new Date(), symbol);

  // ---- Trade plan: pullback limit, never a chase ----
  const dir = lean === "LONG" ? 1 : -1;
  const refs = lean === "LONG"
    ? [ema9, vwap, ema21, lev.supports[0]?.price].filter((x): x is number => !!x && x <= price + atr * 0.1)
    : [ema9, vwap, ema21, lev.resistances[0]?.price].filter((x): x is number => !!x && x >= price - atr * 0.1);
  let entry = refs.length ? (lean === "LONG" ? Math.max(...refs) : Math.min(...refs)) : price - dir * atr * 0.3;
  if (Math.abs(price - entry) > atr * 1.6) entry = price - dir * atr * 1.1; // don't wait for a fantasy fill
  const swingStop = lean === "LONG" ? (l1?.price ?? price - atr) - atr * 0.18 : (h1?.price ?? price + atr) + atr * 0.18;
  const rawRisk = Math.abs(entry - swingStop);
  const riskDist = clamp(rawRisk, atr * 0.75, atr * 1.8);
  const stop = entry - dir * riskDist;
  const opposing = lean === "LONG" ? lev.resistances[0]?.price : lev.supports[0]?.price;
  let tp2 = entry + dir * riskDist * 1.9;
  if (opposing && Math.abs(opposing - entry) > riskDist * 1.25 && Math.abs(opposing - entry) < riskDist * 2.4) tp2 = opposing - dir * atr * 0.06;
  const plan = {
    side: lean, entry,
    entryLow: Math.min(entry - atr * 0.13, entry + atr * 0.13),
    entryHigh: Math.max(entry - atr * 0.13, entry + atr * 0.13),
    stop, tp1: entry + dir * riskDist * 1.0, tp2, tp3: entry + dir * riskDist * 2.9,
    riskDist, riskPct: (riskDist / price) * 100,
    rr2: Math.abs(tp2 - entry) / riskDist,
    distanceAtr: Math.abs(price - entry) / atr,
    isChase: Math.abs(price - entry) > atr * 0.55,
    trigger: lean === "LONG"
      ? `A ${timeframe} close holding above ${fp(entry)} after a dip into the zone — or a bullish engulfing off it. No close, no trade.`
      : `A ${timeframe} close holding below ${fp(entry)} after a bounce into the zone — or a bearish engulfing off it. No close, no trade.`,
    invalidation: lean === "LONG"
      ? `A close below ${fp(stop)}${l1 ? ` (through the swing low at ${fp(l1.price)})` : ""} kills the idea outright. Don't move the stop to "give it room".`
      : `A close above ${fp(stop)}${h1 ? ` (through the swing high at ${fp(h1.price)})` : ""} kills the idea outright. Don't move the stop to "give it room".`,
  };

  const checklist = [
    { label: lean === "LONG" ? "Price above session VWAP" : "Price below session VWAP", pass: dir * vwapDist > 0, detail: `VWAP ${fp(vwap)}` },
    { label: `EMA stack agrees (${lean === "LONG" ? "9 > 21" : "9 < 21"})`, pass: dir * (ema9 - ema21) > 0, detail: `${fp(ema9)} vs ${fp(ema21)}` },
    { label: "Structure isn't fighting you", pass: dir * structureScore >= 0, detail: structureLabel },
    { label: isProxyFlow ? "Proxy flow on your side" : "Taker flow on your side", pass: dir * deltaPct > 2, detail: `${deltaPct >= 0 ? "+" : "−"}${Math.abs(deltaPct).toFixed(0)}% ${isProxyFlow ? "CLV" : "delta"}` },
    { label: "Not chasing an extended move", pass: !extended, detail: `${Math.abs(vwapDist).toFixed(2)} ATR from VWAP · RSI ${rsi.toFixed(0)}` },
    { label: "Volatility worth scalping", pass: adx >= 16 || squeeze, detail: `ADX ${adx.toFixed(0)} · ATR ${((atr / price) * 100).toFixed(2)}%` },
    { label: "Room to the next level (≥1.2R)", pass: !opposing || Math.abs(opposing - entry) >= riskDist * 1.2, detail: opposing ? `Next ${lean === "LONG" ? "resistance" : "support"} ${fp(opposing)}` : "Open sky" },
  ];
  const passed = checklist.filter((x) => x.pass).length;
  // A weighted score can look fine while the basic conditions for a scalp aren't met.
  if (passed < 4) { bias = "NO TRADE"; grade = "—"; confidence = Math.min(confidence, 54); }

  const sorted = [...components].sort((a, b) => Math.abs(b.score * b.weight) - Math.abs(a.score * a.weight));
  const driversFor = sorted.filter((x) => dir * x.score > 10).slice(0, 3).map((x) => `${x.name}: ${x.detail}`);
  const driversAgainst = sorted.filter((x) => dir * x.score < -10).slice(0, 3).map((x) => `${x.name}: ${x.detail}`);

  const warnings: string[] = [];
  if (extended) warnings.push(`Extended — ${Math.abs(vwapDist).toFixed(1)} ATR from VWAP with RSI ${rsi.toFixed(0)}. The easy money in this leg is gone; only the pullback is tradeable.`);
  if (adx < 16) warnings.push(`ADX ${adx.toFixed(0)} means chop. Expect wicks through both sides of your level and keep size honest.`);
  if (sess.quality === "Thin" && inst.category !== "deriv") warnings.push(`${sess.name} — spreads and slippage can clip a tight scalp stop.`);
  if (volumeRatio < 0.65) warnings.push(`Volume is only ${volumeRatio.toFixed(2)}× average. Moves without participation tend to get retraced.`);
  if (opposing && Math.abs(opposing - price) < atr * 0.7) warnings.push(`A tested ${lean === "LONG" ? "resistance" : "support"} at ${fp(opposing)} is sitting right in front of price. Take profit into it, don't hope through it.`);
  if (passed <= 3) warnings.push(`Only ${passed} of 7 checklist items pass. That's a coin flip wearing a suit.`);
  if (!warnings.length) warnings.push("Nothing structural is arguing against the plan — which is precisely when traders oversize. Keep the risk where you planned it.");

  const playbook = bias === "NO TRADE"
    ? { name: "Stand aside & stalk", desc: squeeze ? "Bands are coiled and nobody has won yet. Mark both edges and trade the first real expansion close." : "Confluence isn't there. The best scalp right now is the one you don't take — set alerts at the levels and let price come to you.", steps: [`Alert on a close through ${fp(lev.resistances[0]?.price ?? price + atr)} (long trigger)`, `Alert on a close through ${fp(lev.supports[0]?.price ?? price - atr)} (short trigger)`, "Re-run the read on the next 15m close, not on every tick"] }
    : bosUp || bosDn
      ? { name: "Breakout retest scalp", desc: "Structure just broke. Professionals don't chase the break — they buy the retest of the level that just flipped.", steps: [`Rest a limit in ${fp(plan.entryLow)} – ${fp(plan.entryHigh)}`, "Demand a rejection wick or engulfing before adding", `Bank half at TP1 (${fp(plan.tp1)}), stop to breakeven, let the rest run`] }
      : adx < 18
        ? { name: "Range-edge fade", desc: "No trend to follow, so the edges are the trade and the middle is a donation.", steps: ["Only engage at the zone — never mid-range", "Targets stay inside the range; don't plan for a breakout", "If the edge breaks on volume, you're out, not averaging"] }
        : Math.abs(vwapDist) < 0.6
          ? { name: "VWAP reclaim scalp", desc: "Price is fighting at the session's average traded price. Whoever wins VWAP usually wins the next leg.", steps: [`Enter the zone ${fp(plan.entryLow)} – ${fp(plan.entryHigh)} on a confirming close`, "A fast failure back through VWAP is your early warning — cut it", `Scale out at ${fp(plan.tp1)} and ${fp(plan.tp2)}`] }
          : { name: "Trend pullback scalp", desc: "The trend is doing the work. Your only job is to get a decent price inside it instead of chasing the highs.", steps: [`Limit into ${fp(plan.entryLow)} – ${fp(plan.entryHigh)} (EMA / VWAP confluence)`, "No fill? No trade. The next pullback is coming", `TP1 ${fp(plan.tp1)} · TP2 ${fp(plan.tp2)} · trail the remainder behind swing ${lean === "LONG" ? "lows" : "highs"}`] };

  const label = instrument(symbol).label;
  const headline = bias === "NO TRADE"
    ? `${label}: no edge right now — ${regime.toLowerCase()}, ${passed}/7 checks pass`
    : `${label}: ${lean.toLowerCase()} bias, grade ${grade} — ${playbook.name.toLowerCase()}`;
  const thesis = bias === "NO TRADE"
    ? `The engine leans ${lean.toLowerCase()} (score ${score > 0 ? "+" : ""}${score}/100) but confidence is only ${confidence}% — the weighted evidence is too weak, or too self-contradictory, to pay spread and fees for. ${structureDetail} Forcing a scalp here means paying spread and fees for a coin flip. The conditional ${lean.toLowerCase()} plan below only becomes live if price reaches the zone and confirms.`
    : `${agreeing} of 7 engines point ${lean === "LONG" ? "up" : "down"} and the weighted score is ${score > 0 ? "+" : ""}${score}/100 in a ${regime.toLowerCase()}. ${structureDetail} The trade isn't "buy now" though — it's a limit at ${fp(entry)}${plan.isChase ? `, a full ${plan.distanceAtr.toFixed(1)} ATR away, because price has already run` : ", close enough to current price to be realistic"}, risking ${plan.riskPct.toFixed(2)}% to the stop for ${plan.rr2.toFixed(1)}R at the main target.`;

  return {
    symbol, timeframe, price, score, confidence, bias, lean, grade, regime, headline, thesis,
    components, checklist, passed, plan, playbook, warnings, driversFor, driversAgainst,
    levels: lev, pattern: pat, session: sess, squeeze, extended,
    structure: { label: structureLabel, detail: structureDetail, bosUp, bosDn, swingHigh: h1?.price ?? null, swingLow: l1?.price ?? null },
    whatChanges: lean === "LONG"
      ? [`A ${timeframe} close below VWAP (${fp(vwap)}) flips location against buyers`, `Losing the swing low ${l1 ? fp(l1.price) : "—"} turns structure bearish (LH/LL)`, isProxyFlow ? "CLV proxy delta flipping hard negative on rising tick activity means sellers took over" : "Taker delta flipping hard negative on expanding volume means distribution, not a dip"]
      : [`A ${timeframe} close back above VWAP (${fp(vwap)}) means sellers lost the session`, `Taking out the swing high ${h1 ? fp(h1.price) : "—"} turns structure bullish (HH/HL)`, isProxyFlow ? "CLV proxy delta flipping hard positive on rising tick activity means buyers took over" : "Taker delta flipping hard positive on expanding volume means real demand, not short covering"],
    ind: {
      rsi, rsiPrev: rsiS[Math.max(0, rsiS.length - 5)], macdHist: last(macd.hist), macd: last(macd.line),
      ema9, ema21, ema50, vwap, atr, atrPct: (atr / price) * 100, adx, plusDI, minusDI,
      stochK: last(stoch.k), stochD: last(stoch.d), bbUpper, bbLower, bbPctB, volumeRatio,
      deltaPct, cvdSlope, vwapDist, roc10,
      rangeHigh: Math.max(...c.slice(-96).map((x) => x.h)), rangeLow: Math.min(...c.slice(-96).map((x) => x.l)),
    },
    series: { ema9: ema9s, ema21: ema21s, ema50: ema50s, vwap: vwapS, rsi: rsiS, bbUpper: bb.upper, bbLower: bb.lower, macdHist: macd.hist },
    flowMode: (isProxyFlow ? "proxy" : "taker") as "proxy" | "taker",
    proxyBars,
    costBps: inst.costBps,
    decimals: inst.decimals,
    computedAt: Date.now(),
  };
}

// ---------- Backtest (no lookahead: signal on close, fill next open, stop checked first) ----------
export type BtTrade = { i: number; t: number; side: Side; entry: number; exit: number; stop: number; target: number; r: number; bars: number; reason: string; costR: number };
export function runBacktest(c: Candle[], strategy: "ema" | "vwap" | "fade", stopAtr: number, targetR: number, direction: "both" | "long" | "short", maxHold = 36, symbol?: string, costBpsOverride?: number) {
  const costBps = typeof costBpsOverride === "number" && isFinite(costBpsOverride) && costBpsOverride >= 0 ? costBpsOverride : symbol ? instrument(symbol).costBps : 8;
  const costRate = costBps / 10000;
  const closes = c.map((x) => x.c);
  const ema9 = emaSeries(closes, 9), ema21 = emaSeries(closes, 21), ema50 = emaSeries(closes, 50);
  const rsi = rsiSeries(closes), atr = atrSeries(c), vwap = vwapSeries(c), bb = bollinger(closes);
  const vol = smaSeries(c.map((x) => x.v), 20);
  const trades: BtTrade[] = [];
  let i = 55;
  const signal = (j: number): Side | null => {
    if (strategy === "ema") {
      if (ema9[j - 1] <= ema21[j - 1] && ema9[j] > ema21[j] && rsi[j] > 47 && rsi[j] < 74 && closes[j] > ema50[j] * 0.999) return "LONG";
      if (ema9[j - 1] >= ema21[j - 1] && ema9[j] < ema21[j] && rsi[j] < 53 && rsi[j] > 26 && closes[j] < ema50[j] * 1.001) return "SHORT";
    } else if (strategy === "vwap") {
      if (closes[j - 1] <= vwap[j - 1] && closes[j] > vwap[j] && c[j].v > vol[j] * 0.9 && rsi[j] > 45) return "LONG";
      if (closes[j - 1] >= vwap[j - 1] && closes[j] < vwap[j] && c[j].v > vol[j] * 0.9 && rsi[j] < 55) return "SHORT";
    } else {
      if (rsi[j - 1] < 33 && rsi[j] >= 33 && closes[j] < bb.lower[j] + (bb.upper[j] - bb.lower[j]) * 0.25) return "LONG";
      if (rsi[j - 1] > 67 && rsi[j] <= 67 && closes[j] > bb.upper[j] - (bb.upper[j] - bb.lower[j]) * 0.25) return "SHORT";
    }
    return null;
  };
  while (i < c.length - 2) {
    const s = signal(i);
    if (!s || (direction === "long" && s === "SHORT") || (direction === "short" && s === "LONG")) { i++; continue; }
    const dir = s === "LONG" ? 1 : -1;
    const entry = c[i + 1].o;
    const risk = Math.max(atr[i] * stopAtr, entry * Math.max(costRate * 1.2, 0.0001));
    const stop = entry - dir * risk, target = entry + dir * risk * targetR;
    let exit = 0, bars = 0, reason = "Time stop";
    for (let j = i + 1; j < Math.min(c.length, i + 1 + maxHold); j++) {
      bars = j - i;
      if (dir > 0 ? c[j].l <= stop : c[j].h >= stop) { exit = stop; reason = "Stopped"; break; }
      if (dir > 0 ? c[j].h >= target : c[j].l <= target) { exit = target; reason = "Target"; break; }
      exit = c[j].c;
    }
    const fees = entry * costRate; // asset-specific round-trip spread/fee + slippage
    const r = ((exit - entry) * dir - fees) / risk;
    trades.push({ i: i + 1, t: c[i + 1].t, side: s, entry, exit, stop, target, r, bars, reason, costR: fees / risk });
    i += Math.max(1, bars);
  }
  let equity = 10000, peak = 10000, maxDd = 0;
  const curve = [{ t: c[0]?.t ?? 0, v: 10000 }];
  trades.forEach((t) => { equity *= 1 + t.r * 0.01; peak = Math.max(peak, equity); maxDd = Math.max(maxDd, (peak - equity) / peak); curve.push({ t: t.t, v: equity }); });
  const wins = trades.filter((t) => t.r > 0), losses = trades.filter((t) => t.r <= 0);
  const grossW = wins.reduce((a, t) => a + t.r, 0), grossL = Math.abs(losses.reduce((a, t) => a + t.r, 0));
  let streak = 0, worstStreak = 0;
  trades.forEach((t) => { streak = t.r <= 0 ? streak + 1 : 0; worstStreak = Math.max(worstStreak, streak); });
  return {
    trades, curve,
    stats: {
      count: trades.length, winRate: trades.length ? (wins.length / trades.length) * 100 : 0,
      netR: trades.reduce((a, t) => a + t.r, 0), expectancy: trades.length ? trades.reduce((a, t) => a + t.r, 0) / trades.length : 0,
      profitFactor: grossL ? grossW / grossL : grossW > 0 ? 99 : 0,
      avgWin: wins.length ? grossW / wins.length : 0, avgLoss: losses.length ? -grossL / losses.length : 0,
      maxDd: maxDd * 100, finalEquity: equity, worstStreak,
      avgBars: trades.length ? trades.reduce((a, t) => a + t.bars, 0) / trades.length : 0,
      costBps,
      avgCostR: trades.length ? trades.reduce((a, t) => a + t.costR, 0) / trades.length : 0,
      grossR: trades.reduce((a, t) => a + t.r + t.costR, 0),
      longR: trades.filter((t) => t.side === "LONG").reduce((a, t) => a + t.r, 0),
      shortR: trades.filter((t) => t.side === "SHORT").reduce((a, t) => a + t.r, 0),
    },
  };
}

/** Public wrapper so agent backtests can evaluate the same ADX the desk uses. */
export function adxSeries(c: Candle[], period = 14) {
  return adxCalc(c, period);
}
