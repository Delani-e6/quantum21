import {
  Candle,
  DERIV_GRANULARITY,
  FeedSource,
  INSTRUMENTS,
  Instrument,
  MarketCategory,
  MarketProvider,
  TIMEFRAMES,
  candleClv,
  clamp,
  instrument,
  resolveSymbol,
} from "./engine";
import { recordFeed } from "@/lib/feed-health";

export const DERIV_WS_URL =
  process.env.NEXT_PUBLIC_DERIV_WS_URL || "wss://api.derivws.com/trading/v1/options/ws/public?app_id=1089";

export type Book = { bids: [number, number][]; asks: [number, number][] };
export type MarketData = {
  symbol: string;
  interval: string;
  candles: Candle[];
  book: Book | null;
  source: FeedSource;
  provider: MarketProvider;
  category: MarketCategory;
  hasOrderBook: boolean;
  flowMode: "taker" | "proxy";
  marketClosed: boolean;
  lastCandleAgeSec: number;
  fetchedAt: number;
};

const LIVE_TTL_MS = 3000;

/**
 * Real data only by default. When every live venue is unreachable the engine now throws
 * instead of quietly inventing prices. Set TALON_ALLOW_SIM=1 to opt back in to the
 * deterministic simulator (offline demos, tests).
 */
export const ALLOW_SIM = process.env.TALON_ALLOW_SIM === "1";
const YAHOO_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const CACHE_MAX_ENTRIES = 140;
const cache = new Map<string, { at: number; data: unknown }>();
async function cached<T>(key: string, ttl: number, fn: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit) {
    if (Date.now() - hit.at < ttl) {
      // Refresh recency so hot keys survive eviction.
      cache.delete(key);
      cache.set(key, hit);
      return hit.data as T;
    }
    cache.delete(key);
  }
  const data = await fn();
  cache.set(key, { at: Date.now(), data });
  // LRU bound: candle payloads are large, so never let the map grow without limit.
  while (cache.size > CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  return data;
}

/**
 * Bounded fan-out: run async work with at most `limit` in flight.
 * Used for 30-instrument sweeps so one tickers/scan call can't open dozens of
 * simultaneous venue requests and block the event loop on JSON parsing.
 */
export async function mapLimit<T, U>(items: readonly T[], limit: number, fn: (item: T, i: number) => Promise<U>): Promise<U[]> {
  const out = new Array<U>(items.length);
  let next = 0;
  const workers = new Array(Math.max(1, Math.min(limit, items.length))).fill(0).map(async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

// ===========================================================================
// Binance public market-data mirror (geo-unrestricted)
// ===========================================================================
async function binance(path: string) {
  const res = await fetch(`https://data-api.binance.vision/api/v3/${path}`, {
    signal: AbortSignal.timeout(5000),
    headers: { accept: "application/json" },
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Binance ${res.status}`);
  return res.json();
}

// ===========================================================================
// Deriv Options public WebSocket (no auth, no token — public market data)
// The legacy wss://ws.derivws.com/websockets/v3 endpoint now returns HTTP 520;
// the current public feed is wss://api.derivws.com/trading/v1/options/ws/public.
// Wire protocol (ticks_history / candles) is identical to the v3 API.
// ===========================================================================
type PendingDeriv = {
  resolve: (data: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

let derivWs: WebSocket | null = null;
let derivConnecting: Promise<WebSocket> | null = null;
let derivReqSeq = 1;
let derivDownUntil = 0;
let derivIdleTimer: ReturnType<typeof setTimeout> | null = null;
let derivKeepAlive: ReturnType<typeof setInterval> | null = null;
const derivPending = new Map<number, PendingDeriv>();
const derivSymbolBlockedUntil = new Map<string, number>();

function clearDerivTimers() {
  if (derivIdleTimer) {
    clearTimeout(derivIdleTimer);
    derivIdleTimer = null;
  }
  if (derivKeepAlive) {
    clearInterval(derivKeepAlive);
    derivKeepAlive = null;
  }
}

function failAllDeriv(reason: string, tripBreaker: boolean) {
  if (tripBreaker) derivDownUntil = Date.now() + 30_000;
  for (const [id, p] of derivPending) {
    clearTimeout(p.timer);
    p.reject(new Error(reason));
    derivPending.delete(id);
  }
  clearDerivTimers();
  if (derivWs) {
    try {
      derivWs.close();
    } catch {
      /* ignore */
    }
    derivWs = null;
  }
  derivConnecting = null;
}

function scheduleDerivIdleClose() {
  if (derivIdleTimer) clearTimeout(derivIdleTimer);
  if (derivPending.size > 0) return;
  // Sessions drop after ~2 min idle; close our pooled socket well before that.
  derivIdleTimer = setTimeout(() => {
    if (derivPending.size === 0 && derivWs) failAllDeriv("idle", false);
  }, 20_000);
}

function openDerivSocket(): Promise<WebSocket> {
  if (typeof WebSocket === "undefined") return Promise.reject(new Error("WebSocket unavailable"));
  if (Date.now() < derivDownUntil) return Promise.reject(new Error("Deriv WS cooldown"));
  if (derivWs && derivWs.readyState === WebSocket.OPEN) return Promise.resolve(derivWs);
  if (derivConnecting) return derivConnecting;

  derivConnecting = new Promise<WebSocket>((resolve, reject) => {
    let settled = false;
    let ws: WebSocket;
    try {
      ws = new WebSocket(DERIV_WS_URL);
    } catch (err) {
      derivDownUntil = Date.now() + 30_000;
      derivConnecting = null;
      reject(err instanceof Error ? err : new Error("Deriv WS init failed"));
      return;
    }

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      derivDownUntil = Date.now() + 30_000;
      derivConnecting = null;
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      reject(new Error("Deriv WS connect timeout"));
    }, 3000);

    ws.onopen = () => {
      if (settled) {
        try {
          ws.close();
        } catch {
          /* ignore */
        }
        return;
      }
      settled = true;
      clearTimeout(timer);
      derivWs = ws;
      derivConnecting = null;
      derivDownUntil = 0;
      scheduleDerivIdleClose();
      // Keep-alive ping so a busy tab never trips the 2-minute session timeout.
      derivKeepAlive = setInterval(() => {
        if (!derivWs || derivWs.readyState !== WebSocket.OPEN) return;
        try {
          derivWs.send(JSON.stringify({ ping: 1 }));
        } catch {
          /* ignore */
        }
      }, 25_000);
      resolve(ws);
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
        const id = Number(msg.req_id);
        const pending = derivPending.get(id);
        if (!pending) return;
        derivPending.delete(id);
        clearTimeout(pending.timer);
        scheduleDerivIdleClose();
        pending.resolve(msg);
      } catch {
        /* ignore malformed frame */
      }
    };

    ws.onerror = () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        derivDownUntil = Date.now() + 30_000;
        derivConnecting = null;
        reject(new Error("Deriv WS connection error"));
      } else {
        failAllDeriv("Deriv WS error", true);
      }
    };

    ws.onclose = () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        derivDownUntil = Date.now() + 30_000;
        derivConnecting = null;
        reject(new Error("Deriv WS closed before open"));
      } else if (derivWs === ws) {
        failAllDeriv("Deriv WS closed", derivPending.size > 0);
      }
    };
  });

  return derivConnecting;
}

async function derivRequest(payload: Record<string, unknown>, timeoutMs = 9000): Promise<Record<string, unknown>> {
  const ws = await openDerivSocket();
  const reqId = derivReqSeq++;
  if (derivIdleTimer) {
    clearTimeout(derivIdleTimer);
    derivIdleTimer = null;
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      derivPending.delete(reqId);
      scheduleDerivIdleClose();
      reject(new Error("Deriv WS request timeout"));
    }, timeoutMs);
    derivPending.set(reqId, { resolve, reject, timer });
    try {
      ws.send(JSON.stringify({ ...payload, req_id: reqId }));
    } catch (err) {
      clearTimeout(timer);
      derivPending.delete(reqId);
      failAllDeriv("Deriv WS send error", true);
      reject(err instanceof Error ? err : new Error("Deriv WS send failed"));
    }
  });
}

type DerivRawCandle = { epoch: number | string; open: number | string; high: number | string; low: number | string; close: number | string };

/** Converts Deriv OHLC candles (no volume field) into TALON candles with CLV-based tick-activity proxy. */
export function derivCandlesToCandles(raw: DerivRawCandle[], symbol: string, interval: string): Candle[] {
  const inst = instrument(symbol);
  const minutes = TIMEFRAMES.find((t) => t.id === interval)?.minutes ?? 5;
  const baseVol = Math.max(20, minutes * 30);
  const expectedRange = Math.max(inst.pipSize, inst.base * inst.vol * Math.sqrt(minutes) * 2.2);
  return raw.map((k) => {
    const o = Number(k.open);
    const h = Number(k.high);
    const l = Number(k.low);
    const c = Number(k.close);
    const range = Math.max(h - l, inst.pipSize * 0.1);
    const activity = clamp(range / expectedRange, 0.35, 3.6);
    const v = Math.round(baseVol * activity);
    const clv = candleClv({ o, h, l, c });
    const buy = v * clamp(0.5 + clv * 0.5, 0.05, 0.95);
    return { t: Number(k.epoch) * 1000, o, h, l, c, v, buy };
  });
}

async function derivHistory(inst: Instrument, interval: string, limit: number): Promise<Candle[]> {
  const blockedUntil = derivSymbolBlockedUntil.get(inst.feedSymbol) ?? 0;
  if (Date.now() < derivDownUntil || Date.now() < blockedUntil) throw new Error("Deriv backoff");
  const granularity = DERIV_GRANULARITY[interval];
  if (!granularity) throw new Error(`Deriv granularity missing for ${interval}`);
  let resp: Record<string, unknown>;
  try {
    resp = await derivRequest({
      ticks_history: inst.feedSymbol,
      end: "latest",
      count: Math.min(5000, Math.max(limit, 60)),
      style: "candles",
      granularity,
    });
  } catch (err) {
    // Per-request timeout: let the caller fall through, but never trip the global breaker
    // (that is reserved for socket-level connection failures in openDerivSocket).
    throw err;
  }
  if (resp.error) {
    const code = String((resp.error as { code?: string }).code ?? "error");
    // InvalidSymbol / MarketIsClosed: back off just this symbol, keep the pooled socket alive.
    derivSymbolBlockedUntil.set(inst.feedSymbol, Date.now() + 60_000);
    throw new Error(`Deriv ${code}`);
  }
  const raw = resp.candles as DerivRawCandle[] | undefined;
  if (!Array.isArray(raw) || raw.length < 20) throw new Error("Deriv thin history");
  return derivCandlesToCandles(raw, inst.symbol, interval).slice(-limit);
}

// ===========================================================================
// Yahoo Finance public chart feed (real-time FX / indices / metals / WTI)
// Used as the primary feed for WTI crude and the real-data secondary feed for
// every Deriv-routed market, so failed venue calls still resolve to live data.
// ===========================================================================
type YahooSpec = { interval: string; range: string; bucketMin: number };

function yahooSpec(timeframe: string): YahooSpec {
  switch (timeframe) {
    case "1m":
      return { interval: "1m", range: "5d", bucketMin: 1 };
    case "3m":
      return { interval: "1m", range: "5d", bucketMin: 3 };
    case "5m":
      return { interval: "5m", range: "1mo", bucketMin: 5 };
    case "15m":
      return { interval: "15m", range: "1mo", bucketMin: 15 };
    case "1h":
      return { interval: "1h", range: "6mo", bucketMin: 60 };
    case "4h":
      return { interval: "1h", range: "2y", bucketMin: 240 };
    default:
      return { interval: "5m", range: "1mo", bucketMin: 5 };
  }
}

let yahooDownUntil = 0;

async function yahooHistory(inst: Instrument, timeframe: string, limit: number): Promise<Candle[]> {
  if (!inst.yahooSymbol) throw new Error("No Yahoo symbol");
  if (Date.now() < yahooDownUntil) throw new Error("Yahoo backoff");
  const spec = yahooSpec(timeframe);
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(inst.yahooSymbol)}?interval=${spec.interval}&range=${spec.range}&includePrePost=false`;
  let res: Response;
  try {
    res = await fetch(url, {
      signal: AbortSignal.timeout(8000),
      headers: { accept: "application/json", "User-Agent": YAHOO_UA },
      cache: "no-store",
    });
  } catch (err) {
    yahooDownUntil = Date.now() + 15_000;
    throw err;
  }
  if (!res.ok) {
    yahooDownUntil = Date.now() + 30_000;
    throw new Error(`Yahoo ${res.status}`);
  }
  const data = (await res.json()) as {
    chart?: { result?: { timestamp?: number[]; indicators?: { quote?: { open?: (number | null)[]; high?: (number | null)[]; low?: (number | null)[]; close?: (number | null)[]; volume?: (number | null)[] }[] } }[]; error?: unknown };
  };
  const result = data.chart?.result?.[0];
  const ts = result?.timestamp;
  const q = result?.indicators?.quote?.[0];
  if (!Array.isArray(ts) || !ts.length || !q) throw new Error("Yahoo empty chart");

  const bucketMs = spec.bucketMin * 60_000;
  const buckets = new Map<number, { t: number; o: number; h: number; l: number; c: number; v: number; realVol: boolean }>();
  for (let i = 0; i < ts.length; i++) {
    const o = q.open?.[i];
    const h = q.high?.[i];
    const l = q.low?.[i];
    const c = q.close?.[i];
    if (o == null || h == null || l == null || c == null) continue;
    const t = Math.floor((ts[i] * 1000) / bucketMs) * bucketMs;
    const rawVol = q.volume?.[i];
    const vol = typeof rawVol === "number" && rawVol > 0 ? rawVol : 0;
    const b = buckets.get(t);
    if (!b) buckets.set(t, { t, o, h, l, c, v: vol, realVol: vol > 0 });
    else {
      b.h = Math.max(b.h, h);
      b.l = Math.min(b.l, l);
      b.c = c;
      b.v += vol;
      if (vol > 0) b.realVol = true;
    }
  }
  const ordered = Array.from(buckets.values()).sort((a, b) => a.t - b.t);
  if (ordered.length < 30) throw new Error("Yahoo thin history");

  const out: Candle[] = ordered.map((b) => {
    const range = b.h - b.l;
    // FX pairs come back with zero volume; derive a tick-activity proxy from the real range.
    const v = b.realVol
      ? b.v
      : Math.max(5, Math.round((range / Math.max(inst.pipSize, 1e-9)) * 12 * (spec.bucketMin / 5)));
    const clv = candleClv({ o: b.o, h: b.h, l: b.l, c: b.c });
    return { t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v, buy: v * clamp(0.5 + clv * 0.5, 0.05, 0.95) };
  });
  return out.slice(-limit);
}

// ===========================================================================
// Deterministic simulated feed (LAST-RESORT fallback only: all real venues down)
// ===========================================================================
function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}
function rand(seed: number, n: number) {
  let x = (seed ^ Math.imul(n + 1, 2654435761)) >>> 0;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  return ((x >>> 0) % 100000) / 100000;
}

export function simulatedCandles(symbol: string, interval: string, limit: number, anchorBase?: number): Candle[] {
  const inst = instrument(symbol);
  const minutes = TIMEFRAMES.find((t) => t.id === interval)?.minutes ?? 5;
  const step = minutes * 60_000;
  const endIdx = Math.floor(Date.now() / step);
  const seed = hash(inst.symbol + interval);
  const base = anchorBase && isFinite(anchorBase) && anchorBase > 0 ? anchorBase : inst.base;
  const vol = inst.vol * Math.sqrt(minutes);
  const factor = Math.pow(10, inst.decimals);
  const round = (v: number) => Math.round(v * factor) / factor;
  const profile = inst.simProfile ?? "normal";

  let price = base * (1 + Math.sin(seed % 17) * (inst.category === "forex" ? 0.008 : 0.025));
  const out: Candle[] = [];
  for (let k = 0; k < limit; k++) {
    const idx = endIdx - limit + 1 + k;
    const r = (n: number) => rand(seed, idx * 11 + n);
    const trendiness = 0.55 + 0.45 * Math.sin(idx / 190 + (seed % 7));
    const regime = (Math.sin(idx / 42 + (seed % 9)) * 0.16 + Math.sin(idx / 13.7 + (seed % 5)) * 0.07) * trendiness;
    const meanReversion = -Math.log(Math.max(price, 1e-6) / base) * 0.0018 * Math.sqrt(minutes);

    let ret = 0;
    let isSpike = false;
    if (profile === "boom" || profile === "crash") {
      const sign = profile === "boom" ? 1 : -1;
      const spikeProb = clamp(0.05 * Math.sqrt(minutes), 0.05, 0.16);
      const counterDrift = (spikeProb * 2.0) / Math.max(0.2, 1 - spikeProb);
      if (r(90) < spikeProb) {
        ret = sign * vol * (1.35 + r(91) * 1.3) + meanReversion;
        isSpike = true;
      } else {
        ret = -sign * vol * counterDrift * (0.65 + r(1) * 0.7) + vol * regime * 0.28 + meanReversion;
      }
    } else if (profile === "step") {
      const steps = Math.round(((r(1) + r(2) - 1) * 10 + regime * 4) * Math.sqrt(minutes));
      ret = (steps * inst.pipSize) / Math.max(price, 1e-6) + meanReversion;
    } else {
      const shock = r(90) > 0.98 ? (r(91) > 0.5 ? 1.55 : -1.55) : 0;
      const noise = ((r(1) + r(2) + r(3)) / 3 - 0.5) * 3.1;
      ret = vol * (regime + noise + shock) + meanReversion;
      isSpike = shock !== 0;
    }

    const o = round(price);
    const c = round(Math.max(inst.pipSize, o * (1 + ret)));
    const wickScale = isSpike ? 0.12 : 0.48;
    const h = round(Math.max(o, c) * (1 + vol * (0.08 + r(4) * wickScale)));
    const l = round(Math.max(inst.pipSize, Math.min(o, c) * (1 - vol * (0.08 + r(5) * wickScale))));
    const participation = 0.55 + r(6) * 1.05 + (Math.abs(ret) / Math.max(vol, 1e-9)) * 0.42 + (isSpike ? 1.4 : 0);
    const v = inst.hasOrderBook
      ? (2_400_000 / Math.max(base, 0.001)) * Math.sqrt(minutes) * participation
      : Math.max(10, Math.round(35 * minutes * participation));
    const buy = inst.hasOrderBook
      ? v * clamp(0.5 + ret / Math.max(vol * 3.2, 1e-9) + (r(7) - 0.5) * 0.13, 0.14, 0.86)
      : v * clamp(0.5 + candleClv({ o, h, l, c }) * 0.5, 0.08, 0.92);

    out.push({ t: idx * step, o, h, l, c, v, buy });
    price = c;
  }
  return out;
}

// ===========================================================================
// Public API
// ===========================================================================
export async function getCandles(symbolRaw: string, interval: string, limit = 320): Promise<{ candles: Candle[]; source: FeedSource }> {
  const symbol = resolveSymbol(symbolRaw);
  const inst = instrument(symbol);
  return cached(`k:${symbol}:${interval}:${limit}`, LIVE_TTL_MS, async () => {
    // 1) Primary venue
    if (inst.provider === "binance") {
      const t0 = Date.now();
      try {
        const raw = await binance(`klines?symbol=${inst.feedSymbol}&interval=${interval}&limit=${limit}`);
        if (!Array.isArray(raw) || raw.length < 40) recordFeed("binance", false, Date.now() - t0, "short or invalid response");
        if (Array.isArray(raw) && raw.length >= 40) {
          recordFeed("binance", true, Date.now() - t0);
          const candles: Candle[] = raw.map((k: (string | number)[]) => ({
            t: Number(k[0]),
            o: +k[1],
            h: +k[2],
            l: +k[3],
            c: +k[4],
            v: +k[5],
            buy: +k[9],
          }));
          return { candles, source: "BINANCE" as const };
        }
      } catch (e) {
        recordFeed("binance", false, Date.now() - t0, e);
      }
    }
    if (inst.provider === "deriv") {
      const t0 = Date.now();
      try {
        const candles = await derivHistory(inst, interval, limit);
        recordFeed("deriv", true, Date.now() - t0);
        return { candles, source: "DERIV" as const };
      } catch (e) {
        recordFeed("deriv", false, Date.now() - t0, e);
      }
    }
    // 2) Real-data secondary feed (Yahoo Finance) — also primary for WTI crude
    if (inst.yahooSymbol) {
      const t0 = Date.now();
      try {
        const candles = await yahooHistory(inst, interval, limit);
        recordFeed("yahoo", true, Date.now() - t0);
        return { candles, source: "YAHOO" as const };
      } catch (e) {
        recordFeed("yahoo", false, Date.now() - t0, e);
      }
    }
    // 3) Last-resort deterministic simulation — opt-in only (TALON_ALLOW_SIM=1)
    if (!ALLOW_SIM) {
      throw new Error(`No live market data for ${symbol} ${interval}: every venue is unreachable. Check server internet access and venue availability.`);
    }
    return { candles: simulatedCandles(symbol, interval, limit), source: "SIM" as const };
  });
}

function candleAgeSec(candles: Candle[]): number {
  const lastT = candles[candles.length - 1]?.t ?? 0;
  return Math.max(0, Math.round((Date.now() - lastT) / 1000));
}

export async function getMarket(symbolRaw: string, interval: string, limit = 320): Promise<MarketData> {
  const symbol = resolveSymbol(symbolRaw);
  const inst = instrument(symbol);
  const { candles, source } = await getCandles(symbol, interval, limit);

  let book: Book | null = null;
  if (inst.hasOrderBook && source === "BINANCE") {
    try {
      book = await cached(`d:${symbol}`, LIVE_TTL_MS, async () => {
        // Raw top-of-book is tick-by-tick noise (BTC levels sit a cent apart),
        // so we bucket 500 levels into ~2.5bp bands — depth a trader can read.
        const raw = await binance(`depth?symbol=${inst.feedSymbol}&limit=500`);
        const mid = (Number(raw.bids[0]?.[0]) + Number(raw.asks[0]?.[0])) / 2 || candles[candles.length - 1].c;
        const band = mid * 0.00025;
        const bucket = (rows: string[][], dir: number): [number, number][] => {
          const out: [number, number][] = [];
          for (const [ps, qs] of rows) {
            const p = +ps;
            const q = +qs;
            const idx = Math.min(11, Math.floor(Math.abs(p - mid) / band));
            if (!out[idx]) out[idx] = [mid + dir * band * (idx + 0.5), 0];
            out[idx][1] += q;
          }
          return out.filter(Boolean);
        };
        return { bids: bucket(raw.bids as string[][], -1), asks: bucket(raw.asks as string[][], 1) };
      });
    } catch {
      book = null;
    }
  }

  const tfMinutes = TIMEFRAMES.find((t) => t.id === interval)?.minutes ?? 5;
  const lastCandleAgeSec = candleAgeSec(candles);
  // A live market should have printed a candle within 3 bar periods.
  // Threshold tolerates the ~10 min delay on Yahoo commodity bars while still flagging
  // genuine weekend / between-session closures (hours-old last candle).
  const marketClosed = source !== "SIM" && lastCandleAgeSec > Math.max(tfMinutes * 60 * 3, 20 * 60);

  return {
    symbol,
    interval,
    candles,
    book,
    source,
    provider: inst.provider,
    category: inst.category,
    hasOrderBook: inst.hasOrderBook && !!book,
    flowMode: inst.hasOrderBook && source === "BINANCE" ? "taker" : "proxy",
    marketClosed,
    lastCandleAgeSec,
    fetchedAt: Date.now(),
  };
}

export async function getTickers(category: MarketCategory | "all" = "all") {
  const all = await cached("tickers:all", 8000, async () => {
    const rows = await mapLimit(
      INSTRUMENTS,
      8,
      async (inst) => {
        let feed: Awaited<ReturnType<typeof getCandles>>;
        try {
          feed = await getCandles(inst.symbol, "15m", 96);
        } catch {
          return null; // venue down for this market — leave it out rather than fake it
        }
        const { candles, source } = feed;
        const price = candles[candles.length - 1].c;
        const dayAgo = candles[0].c;
        const ageSec = candleAgeSec(candles);
        return {
          symbol: inst.symbol,
          label: inst.label,
          short: inst.short,
          name: inst.name,
          category: inst.category,
          provider: inst.provider,
          hasOrderBook: inst.hasOrderBook,
          decimals: inst.decimals,
          costBps: inst.costBps,
          price,
          change24h: ((price - dayAgo) / Math.max(dayAgo, 1e-9)) * 100,
          high: Math.max(...candles.map((c) => c.h)),
          low: Math.min(...candles.map((c) => c.l)),
          volume: inst.hasOrderBook ? candles.reduce((a, c) => a + c.v * c.c, 0) : candles.reduce((a, c) => a + c.v, 0),
          spark: candles.slice(-36).map((c) => c.c),
          source,
          marketClosed: source !== "SIM" && ageSec > 15 * 60 * 3,
          lastCandleAgeSec: ageSec,
        };
      },
    );
    const okRows = rows.filter((r): r is NonNullable<typeof r> => r !== null);
    if (okRows.length === 0) throw new Error("No live market data: every venue is unreachable.");
    const sources = Array.from(new Set(okRows.map((r) => r.source)));
    const live = sources.filter((s) => s !== "SIM");
    return {
      tickers: okRows,
      sources,
      liveSources: live,
      allLive: okRows.every((r) => r.source !== "SIM") && okRows.length === rows.length,
      source: live.length ? live.join(" + ") : "SIM",
      fetchedAt: Date.now(),
    };
  });

  if (category === "all") return all;
  const tickers = all.tickers.filter((t) => t.category === category);
  const sources = Array.from(new Set(tickers.map((r) => r.source)));
  const live = sources.filter((s) => s !== "SIM");
  return {
    ...all,
    tickers,
    sources,
    liveSources: live,
    allLive: tickers.every((r) => r.source !== "SIM"),
    source: live.length ? live.join(" + ") : "SIM",
  };
}


/** Lightweight live probe of all three venues (used by the Feed Health panel's "Test now"). */
export async function probeFeeds(): Promise<void> {
  const timed = async (venue: "binance" | "deriv" | "yahoo", fn: () => Promise<unknown>) => {
    const t0 = Date.now();
    try {
      await fn();
      recordFeed(venue, true, Date.now() - t0);
    } catch (e) {
      recordFeed(venue, false, Date.now() - t0, e);
    }
  };
  await Promise.all([
    timed("binance", () => binance("ping")),
    timed("deriv", () => derivRequest({ ping: 1 }, 5000)),
    timed("yahoo", async () => {
      const res = await fetch("https://query1.finance.yahoo.com/v8/finance/chart/EURUSD=X?interval=1d&range=1d", {
        headers: { "User-Agent": YAHOO_UA },
        signal: AbortSignal.timeout(6000),
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`Yahoo ${res.status}`);
    }),
  ]);
}
