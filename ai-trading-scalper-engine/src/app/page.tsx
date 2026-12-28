"use client";

import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Chart, { Overlays } from "@/components/Chart";
import type { VoiceAlertEvent } from "@/components/VoiceAssistant";
import type { Journal as JournalType, Lab as LabType, Scanner as ScannerType } from "@/components/Views";
import type AgentsViewType from "@/components/AgentsView";

// Code-split every non-desk view + voice/engine overlays so the initial bundle
// is just the desk shell + chart. Each chunk loads on first navigation instead.
const Scanner = dynamic(() => import("@/components/Views").then((m) => ({ default: m.Scanner as typeof ScannerType })), {
  ssr: false,
  loading: () => null,
});
const Lab = dynamic(() => import("@/components/Views").then((m) => ({ default: m.Lab as typeof LabType })), {
  ssr: false,
  loading: () => null,
});
const Journal = dynamic(() => import("@/components/Views").then((m) => ({ default: m.Journal as typeof JournalType })), {
  ssr: false,
  loading: () => null,
});
const AgentsView = dynamic(() => import("@/components/AgentsView"), { ssr: false, loading: () => null }) as typeof AgentsViewType;
const VoiceAssistant = dynamic(() => import("@/components/VoiceAssistant"), { ssr: false, loading: () => null });
const EngineCore = dynamic(() => import("@/components/EngineCore"), { ssr: false, loading: () => null });
const EngineCore3D = dynamic(() => import("@/components/EngineCore3D"), { ssr: false, loading: () => null });
import { BiasBadge, Panel, PriceAlert, SavedRead, ScoreBar, Spark, Ticker, TiltCard, Trade, fmtQty, inputCls, labelCls, signed, useInteractive3D, useTickPulse } from "@/components/shared";
import { AssistantAction, DeskView as View, MtfRow, TradePayload, answerQuestion, buildPlanCopyText } from "@/lib/assistant";
import {
  Candle,
  DERIV_GRANULARITY,
  INSTRUMENTS,
  MarketCategory,
  TIMEFRAMES,
  analyze,
  candleClv,
  clamp,
  feedBadgeLabel,
  fmtPct,
  fmtPrice,
  fmtUsd,
  formatSpreadCost,
  instrument,
  isLiveFeed,
  roundTripCostRate,
} from "@/lib/engine";
import { DERIV_WS_URL, derivCandlesToCandles, type Book } from "@/lib/market";
import FeedHealth from "@/components/FeedHealth";
import Landing from "@/components/Landing";
import GlassLight from "@/components/GlassLight";
import {
  Activity, ArrowDownRight, ArrowUpRight, Bell, Bot, BookOpen, Brain, Check, ChevronDown, Copy, Crosshair,
  FlaskConical, Gauge, Landmark, LayoutGrid, Loader2, Pin, Radar, RefreshCw, Search, Send, ShieldAlert,
  Sparkles, Target, TriangleAlert, X, Zap,
} from "lucide-react";

/* KPI tile — cursor-tracked 3D tilt + Z-pop when its streamed value updates. */
function KpiTile({ label, value, note, tone }: { label: string; value: string; note: string; tone: string }) {
  const { pulse } = useTickPulse(value);
  return (
    <TiltCard
      max={5}
      lift={7}
      className={`rounded-lg border border-white/[.07] glass p-2.5 backdrop-blur-sm ${pulse ? "tick-pulse" : ""}`}
    >
      <p className="micro-label text-cyan-400/80">{label}</p>
      <p className={`price-hero mt-1 font-mono text-[17px] font-bold leading-none tabular-nums ${tone}`}>{value}</p>
      <p className="mt-1 truncate font-mono text-[9px] uppercase tracking-[.1em] text-zinc-500">{note}</p>
    </TiltCard>
  );
}

/* Self-updating 1s clocks. Isolated components so the ticking clock never
   re-renders the whole desk (previously a full Home re-render every second). */
const UtcClock = memo(function UtcClock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return <span suppressHydrationWarning>{new Date(now).toUTCString().slice(17, 25)}</span>;
});

function CandleCountdown({ tf }: { tf: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => {
      if (!document.hidden) setNow(Date.now());
    }, 1000);
    return () => clearInterval(t);
  }, []);
  const tfMinutes = TIMEFRAMES.find((t) => t.id === tf)?.minutes ?? 5;
  const stepMs = tfMinutes * 60000;
  const remain = stepMs - (now % stepMs);
  const countdown =
    remain >= 3600000
      ? `${Math.floor(remain / 3600000)}h ${Math.floor((remain % 3600000) / 60000)}m`
      : `${String(Math.floor(remain / 60000)).padStart(2, "0")}:${String(Math.floor((remain % 60000) / 1000)).padStart(2, "0")}`;
  return (
    <div className="text-right">
      <p className="font-mono text-[8px] uppercase tracking-[.1em] text-zinc-400">{tf} CLOSE IN</p>
      <p suppressHydrationWarning className="font-mono text-base font-bold leading-none tabular-nums text-cyan-300">
        {countdown}
      </p>
      <div className="mt-1 h-1 w-20 overflow-hidden rounded-full bg-white/10">
        <div
          className="h-full bg-cyan-400 shadow-[0_0_8px_rgba(0,240,255,0.7)] transition-[width] duration-1000"
          style={{ width: `${((stepMs - remain) / stepMs) * 100}%` }}
        />
      </div>
    </div>
  );
}

export default function Home() {
  const [view, setView] = useState<View>("desk");
  const [symbol, setSymbol] = useState("BTCUSDT");
  const [tf, setTf] = useState("5m");
  const [candles, setCandles] = useState<Candle[]>([]);
  const [book, setBook] = useState<Book | null>(null);
  const [source, setSource] = useState("");
  type CalRow = { grade: string; filled: number; hitRatePct: number | null; avgR: number | null };
  const [cal, setCal] = useState<{ outOfSample: CalRow[] } | null>(null);
  useEffect(() => {
    let dead = false;
    setCal(null);
    fetch(`/api/calibration?symbol=${encodeURIComponent(symbol)}&interval=${tf}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!dead && d && Array.isArray(d.outOfSample)) setCal(d); })
      .catch(() => {});
    return () => { dead = true; };
  }, [symbol, tf]);
  const [tickers, setTickers] = useState<Ticker[]>([]);
  const [mtf, setMtf] = useState<MtfRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [wsLive, setWsLive] = useState(false);
  const [marketClosed, setMarketClosed] = useState(false);
  const [feedAgeSec, setFeedAgeSec] = useState<number | null>(null);
  const [trades, setTrades] = useState<Trade[]>([]);
  const [alerts, setAlerts] = useState<PriceAlert[]>([]);
  const [reads, setReads] = useState<SavedRead[]>([]);
  const [toast, setToast] = useState("");
  const [overlays, setOverlays] = useState<Overlays>({ ema: true, vwap: true, bb: false, levels: true, plan: true, signals: true, smc: false });
  const [openComp, setOpenComp] = useState<string | null>("structure");
  const [search, setSearch] = useState("");
  const [account, setAccount] = useState(10000);
  const [riskPct, setRiskPct] = useState(1);
  const [entryMode, setEntryMode] = useState<"LIMIT" | "MARKET">("LIMIT");
  const [messages, setMessages] = useState<{ role: string; text: string }[]>([]);
  const [question, setQuestion] = useState("");
  const [thinking, setThinking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [voiceAlertEvent, setVoiceAlertEvent] = useState<VoiceAlertEvent | null>(null);
  const [deskTab, setDeskTab] = useState<"all" | "matrix" | "mtf" | "flow" | "analyst">("all");
  const [marketCat, setMarketCat] = useState<MarketCategory | "all">("all");
  const [scannerCat, setScannerCat] = useState<MarketCategory | "all">("all");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerSearch, setPickerSearch] = useState("");
  const [pickerCat, setPickerCat] = useState<MarketCategory | "all">("all");
  const pickerRef = useRef<HTMLDivElement>(null);
  const derivWsCooldownRef = useRef(0);
  const chatRef = useRef<HTMLDivElement>(null);

  const notify = useCallback((m: string) => setToast(m), []);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(""), 5200); return () => clearTimeout(t); }, [toast]);
  useEffect(() => {
    try { const s = JSON.parse(localStorage.getItem("talon-risk") ?? "null"); if (s) { setAccount(s.account || 10000); setRiskPct(s.riskPct || 1); } } catch { /* first visit */ }
  }, []);
  useEffect(() => { try { localStorage.setItem("talon-risk", JSON.stringify({ account, riskPct })); } catch { /* private mode */ } }, [account, riskPct]);

  useEffect(() => {
    fetch("/api/trades").then((r) => r.json()).then((d) => setTrades(d.trades ?? [])).catch(() => {});
    fetch("/api/alerts").then((r) => r.json()).then((d) => { setAlerts(d.alerts ?? []); setReads(d.analyses ?? []); }).catch(() => {});
    const load = () => {
      // Skip background polls while the tab is hidden — the feed resumes on focus.
      if (document.hidden) return;
      fetch("/api/market?mode=tickers").then((r) => r.json()).then((d) => setTickers(d.tickers ?? [])).catch(() => {});
    };
    load();
    const t = setInterval(load, 30000);
    const onVis = () => { if (!document.hidden) load(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", onVis); };
  }, []);

  useEffect(() => {
    let dead = false;
    setLoading(true); setError(""); setSource(""); setBook(null); setCandles([]); setMtf([]); setEntryMode("LIMIT");
    setMarketClosed(false); setFeedAgeSec(null);
    fetch(`/api/market?symbol=${symbol}&interval=${tf}&limit=320`)
      .then((r) => r.json())
      .then((d) => { if (dead) return; if (d.error) throw new Error(d.error); setCandles(d.candles); setBook(d.book); setSource(d.source); setMarketClosed(!!d.marketClosed); setFeedAgeSec(typeof d.lastCandleAgeSec === "number" ? d.lastCandleAgeSec : null); })
      .catch((e) => { if (!dead) setError(e instanceof Error ? e.message : "Feed unavailable"); })
      .finally(() => { if (!dead) setLoading(false); });
    fetch(`/api/market?mode=mtf&symbol=${symbol}`).then((r) => r.json()).then((d) => { if (!dead) setMtf(d.rows ?? []); }).catch(() => {});
    setMessages([{ role: "ai", text: `Reading ${instrument(symbol).label} on the ${tf} now. I'll give you the call, the levels and the reasons — and I'll tell you plainly when there's no trade. Ask me anything about this setup.` }]);
    return () => { dead = true; };
  }, [symbol, tf, reload]);

  // Close compact top-bar market dropdown on outside click
  useEffect(() => {
    if (!pickerOpen) return;
    const onDown = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) setPickerOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [pickerOpen]);

  const sourceRef = useRef(source);
  useEffect(() => { sourceRef.current = source; }, [source]);
  const hasSource = source !== "";

  // Live tick stream routed by provider: Binance WS vs Deriv public WS.
  // Keyed on `hasSource` rather than `source` so an in-place SIM → DERIV upgrade keeps the same socket open.
  useEffect(() => {
    const inst = instrument(symbol);
    const curSource = sourceRef.current;
    if (!hasSource || !curSource) { setWsLive(false); return; }

    if (inst.provider === "binance" && curSource === "BINANCE") {
      const ws = new WebSocket(`wss://data-stream.binance.vision/ws/${inst.feedSymbol.toLowerCase()}@kline_${tf}`);
      ws.onopen = () => setWsLive(true);
      ws.onclose = () => setWsLive(false);
      ws.onerror = () => setWsLive(false);
      ws.onmessage = (ev) => {
        try {
          const k = JSON.parse(ev.data).k;
          if (!k) return;
          const c: Candle = { t: k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c, v: +k.v, buy: +k.V };
          setCandles((prev) => (!prev.length ? prev : prev[prev.length - 1].t === c.t ? [...prev.slice(0, -1), c] : c.t > prev[prev.length - 1].t ? [...prev.slice(-340), c] : prev));
        } catch { /* ignore malformed tick */ }
      };
      const poll = setInterval(() => {
        fetch(`/api/market?symbol=${symbol}&interval=${tf}&limit=320`).then((r) => r.json()).then((d) => { if (d.symbol === symbol) setBook(d.book); }).catch(() => {});
      }, 20000);
      return () => { clearInterval(poll); ws.close(); };
    }

    if (inst.provider === "deriv" && (curSource === "DERIV" || (curSource === "SIM" && Date.now() >= derivWsCooldownRef.current))) {
      let dead = false;
      let gotHistory = false;
      let subId: string | null = null;
      const granularity = DERIV_GRANULARITY[tf] ?? 300;
      let ws: WebSocket;
      try {
        ws = new WebSocket(DERIV_WS_URL);
      } catch {
        derivWsCooldownRef.current = Date.now() + 60_000;
        setWsLive(false);
        return;
      }
      const timeout = setTimeout(() => {
        if (!gotHistory && !dead) {
          derivWsCooldownRef.current = Date.now() + 60_000;
          try { ws.close(); } catch { /* ignore */ }
        }
      }, 3200);
      ws.onopen = () => {
        if (dead) { ws.close(); return; }
        ws.send(JSON.stringify({
          ticks_history: inst.feedSymbol,
          end: "latest",
          count: 320,
          style: "candles",
          granularity,
          subscribe: 1,
        }));
      };
      ws.onmessage = (ev) => {
        if (dead) return;
        try {
          const d = JSON.parse(String(ev.data));
          if (d.error) {
            if (!gotHistory) {
              derivWsCooldownRef.current = Date.now() + 30_000;
              ws.close();
            }
            return;
          }
          if (d.msg_type === "candles" && Array.isArray(d.candles) && d.candles.length >= 40) {
            gotHistory = true;
            clearTimeout(timeout);
            subId = d.subscription?.id ?? null;
            const mapped = derivCandlesToCandles(d.candles, symbol, tf);
            setCandles(mapped);
            setBook(null);
            setSource("DERIV");
            setWsLive(true);
            return;
          }
          if (d.msg_type === "ohlc" && d.ohlc && gotHistory) {
            const o = d.ohlc;
            if (o.id) subId = o.id;
            const tMs = Number(o.open_time) * 1000;
            const open = +o.open, high = +o.high, low = +o.low, close = +o.close;
            setCandles((prev) => {
              if (!prev.length) return prev;
              const clv = candleClv({ o: open, h: high, l: low, c: close });
              const share = clamp(0.5 + clv * 0.5, 0.05, 0.95);
              const lastC = prev[prev.length - 1];
              if (lastC.t === tMs) {
                const v = lastC.v + 1;
                return [...prev.slice(0, -1), { t: tMs, o: open, h: high, l: low, c: close, v, buy: v * share }];
              }
              if (tMs > lastC.t) {
                return [...prev.slice(-340), { t: tMs, o: open, h: high, l: low, c: close, v: 2, buy: 2 * share }];
              }
              return prev;
            });
          }
        } catch { /* ignore malformed tick */ }
      };
      ws.onerror = () => {
        if (!gotHistory) derivWsCooldownRef.current = Date.now() + 60_000;
        if (!dead) setWsLive(false);
      };
      ws.onclose = () => {
        clearTimeout(timeout);
        if (!gotHistory) derivWsCooldownRef.current = Date.now() + 60_000;
        if (!dead) setWsLive(false);
      };
      return () => {
        dead = true;
        clearTimeout(timeout);
        if (subId && ws.readyState === WebSocket.OPEN) {
          try { ws.send(JSON.stringify({ forget: subId })); } catch { /* ignore */ }
        }
        try { ws.close(); } catch { /* ignore */ }
      };
    }

    setWsLive(false);
  }, [hasSource, symbol, tf, reload]);

  // Simulated feed still ticks (asset-aware for Boom/Crash/Step/FX) when live WS is inactive.
  useEffect(() => {
    if (source !== "SIM" || wsLive) return;
    const inst = instrument(symbol);
    const factor = Math.pow(10, inst.decimals);
    const round = (v: number) => Math.round(v * factor) / factor;
    const tickVol = inst.vol * 0.22;
    const t = setInterval(() => {
      setCandles((prev) => {
        if (!prev.length) return prev;
        const lastC = prev[prev.length - 1];
        let drift = (Math.random() - 0.5) * lastC.c * tickVol;
        if (inst.simProfile === "boom") {
          drift = Math.random() < 0.04 ? lastC.c * inst.vol * (0.9 + Math.random() * 0.9) : -lastC.c * tickVol * (0.12 + Math.random() * 0.25);
        } else if (inst.simProfile === "crash") {
          drift = Math.random() < 0.04 ? -lastC.c * inst.vol * (0.9 + Math.random() * 0.9) : lastC.c * tickVol * (0.12 + Math.random() * 0.25);
        } else if (inst.simProfile === "step") {
          drift = (Math.random() < 0.5 ? 1 : -1) * inst.pipSize;
        }
        const c = round(Math.max(inst.pipSize, lastC.c + drift));
        const h = Math.max(lastC.h, c);
        const l = Math.min(lastC.l, c);
        const vAdd = inst.hasOrderBook ? lastC.v * 0.012 * Math.random() : 1;
        const v = lastC.v + vAdd;
        const buy = inst.hasOrderBook ? lastC.buy + vAdd * (drift > 0 ? 0.68 : 0.34) : v * clamp(0.5 + candleClv({ o: lastC.o, h, l, c }) * 0.5, 0.05, 0.95);
        return [...prev.slice(0, -1), { ...lastC, c, h, l, v, buy }];
      });
    }, inst.symbol === "1HZ75V" || inst.symbol === "1HZ100V" ? 1000 : 1400);
    return () => clearInterval(t);
  }, [source, symbol, tf, wsLive]);

  // HTTP live refresh for feeds without a browser WebSocket (Yahoo) and whenever a venue
  // WebSocket is not connected — guarantees every market keeps streaming real candles.
  useEffect(() => {
    if (!source || source === "SIM" || wsLive) return;
    let dead = false;
    const poll = async () => {
      try {
        const r = await fetch(`/api/market?symbol=${symbol}&interval=${tf}&limit=320`, { cache: "no-store" });
        const d = await r.json();
        if (dead || d.error || !Array.isArray(d.candles) || d.symbol !== symbol) return;
        setCandles(d.candles);
        if (d.book !== undefined) setBook(d.book);
        if (typeof d.source === "string") setSource(d.source);
        setMarketClosed(!!d.marketClosed);
        setFeedAgeSec(typeof d.lastCandleAgeSec === "number" ? d.lastCandleAgeSec : null);
      } catch { /* keep last known candles */ }
    };
    const iv = setInterval(poll, 5000);
    return () => { dead = true; clearInterval(iv); };
  }, [source, wsLive, symbol, tf]);

  const interactive3d = useInteractive3D();

  // Ambient 3D depth field — pointer parallax writes two CSS vars (GPU transform only).
  useEffect(() => {
    if (!interactive3d || typeof window === "undefined") return;
    const root = document.documentElement;
    let raf = 0;
    const onMove = (e: PointerEvent) => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const x = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
        const y = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
        root.style.setProperty("--par-x", x.toFixed(3));
        root.style.setProperty("--par-y", y.toFixed(3));
      });
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      if (raf) cancelAnimationFrame(raf);
      root.style.removeProperty("--par-x");
      root.style.removeProperty("--par-y");
    };
  }, [interactive3d]);

  // Defer heavy 7-engine analysis behind urgent updates (ticks, typing):
  // React renders the new candles immediately and computes analysis when idle.
  const deferredCandles = useDeferredValue(candles);
  const a = useMemo(() => deferredCandles.length > 60 ? analyze(deferredCandles, symbol, tf) : null, [deferredCandles, symbol, tf]);
  const pricePulse = useTickPulse(a?.price ?? null);
  const confidencePulse = useTickPulse(a?.confidence ?? null);
  const ticker = tickers.find((t) => t.symbol === symbol);

  // Price alerts, checked on every tick of the market you're watching.
  useEffect(() => {
    if (!a) return;
    const hit = alerts.filter((x) => x.active && x.symbol === symbol && (x.condition === "ABOVE" ? a.price >= x.price : a.price <= x.price));
    if (!hit.length) return;
    setAlerts((prev) => prev.map((x) => hit.some((h) => h.id === x.id) ? { ...x, active: false } : x));
    hit.forEach((h) => fetch("/api/alerts", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: h.id, active: false, triggered: true }) }).catch(() => {}));
    const alertMsg = `Alert hit — ${instrument(symbol).label} is ${hit[0].condition === "ABOVE" ? "through" : "down to"} ${fmtPrice(hit[0].price, symbol)}. ${hit[0].note ? `${hit[0].note}. ` : ""}Wait for a confirming close before entering.`;
    notify(alertMsg);
    setVoiceAlertEvent({ id: hit[0].id * 1000 + (Date.now() % 1000), symbol, text: alertMsg });
  }, [a?.price, alerts, symbol]); // eslint-disable-line react-hooks/exhaustive-deps

  const sizing = useMemo(() => {
    if (!a) return null;
    const dir = a.lean === "LONG" ? 1 : -1;
    const entry = entryMode === "LIMIT" ? a.plan.entry : a.price;
    const stop = entryMode === "LIMIT" ? a.plan.stop : entry - dir * a.plan.riskDist;
    const target = entryMode === "LIMIT" ? a.plan.tp2 : entry + dir * a.plan.riskDist * a.plan.rr2;
    const risk = (account * riskPct) / 100;
    const qty = risk / Math.abs(entry - stop);
    const notional = qty * entry;
    const costRate = roundTripCostRate(symbol);
    return {
      entry,
      stop,
      target,
      risk,
      qty,
      notional,
      leverage: notional / Math.max(account, 1),
      fees: notional * costRate,
      spreadLabel: formatSpreadCost(symbol, entry),
      reward: risk * a.plan.rr2,
    };
  }, [a, account, riskPct, entryMode, symbol]);

  const selectMarket = (s: string) => {
    setSymbol(s);
    const cat = instrument(s).category;
    setMarketCat((prev) => (prev === "all" || prev === cat ? prev : cat));
    setPickerOpen(false);
  };
  const openDesk = (s: string, t?: string) => { selectMarket(s); if (t) setTf(t); setView("desk"); window.scrollTo({ top: 0, behavior: "smooth" }); };

  const saveTrade = useCallback(async (override?: TradePayload) => {
    const payload: TradePayload | null = override ?? (a && sizing ? {
      symbol, side: a.lean, timeframe: tf, entry: sizing.entry, stop: sizing.stop, target: sizing.target,
      quantity: sizing.qty, riskAmount: sizing.risk, mode: entryMode,
      confidence: a.confidence, grade: a.grade, thesis: `${a.playbook.name}. ${a.thesis}`,
    } : null);
    if (!payload) return;
    setSaving(true);
    try {
      const r = await fetch("/api/trades", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        symbol: payload.symbol, side: payload.side, timeframe: payload.timeframe,
        entry: payload.entry, stop: payload.stop, target: payload.target,
        quantity: payload.quantity, riskAmount: payload.riskAmount,
        status: payload.mode === "LIMIT" ? "PLANNED" : "OPEN",
        confidence: payload.confidence, grade: payload.grade, thesis: payload.thesis,
      }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      setTrades((t) => [d.trade, ...t]);
      notify(payload.mode === "LIMIT"
        ? `Plan saved — ${payload.side} ${instrument(payload.symbol).label} limit at ${fmtPrice(payload.entry, payload.symbol)}, risking ${fmtUsd(payload.riskAmount)}. Mark it filled in the Journal when price actually comes to you.`
        : `Paper trade open at market ${fmtPrice(payload.entry, payload.symbol)}. Stop ${fmtPrice(payload.stop, payload.symbol)}, target ${fmtPrice(payload.target, payload.symbol)}. Manage it in the Journal.`);
    } catch (e) { notify(e instanceof Error ? e.message : "Couldn't save that trade."); }
    finally { setSaving(false); }
  }, [a, sizing, symbol, tf, entryMode, notify]);

  const addAlert = useCallback(async (price: number, note: string, targetSymbol?: string, refPrice?: number) => {
    const sym = targetSymbol ?? symbol;
    const basePrice = refPrice ?? a?.price;
    if (!basePrice) return;
    const r = await fetch("/api/alerts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ symbol: sym, price, condition: price >= basePrice ? "ABOVE" : "BELOW", note }) });
    const d = await r.json();
    if (r.ok) { setAlerts((x) => [d.alert, ...x]); notify(`Alert armed for ${instrument(sym).label} at ${fmtPrice(price, sym)} (${note}). You can stop staring at the 1m now.`); }
    else notify(d.error ?? "Couldn't set that alert.");
  }, [a?.price, symbol, notify]);

  const pinRead = useCallback(async (override?: { symbol: string; timeframe: string; bias: string; confidence: number; grade: string; price: number; summary: string }) => {
    const p = override ?? (a ? { symbol, timeframe: tf, bias: a.bias, confidence: a.confidence, grade: a.grade, price: a.price, summary: a.thesis } : null);
    if (!p) return;
    const r = await fetch("/api/alerts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "analysis", ...p }) });
    const d = await r.json();
    if (r.ok) { setReads((x) => [d.analysis, ...x]); notify("Read pinned to the Journal. Grade the engine later, same as yourself."); }
  }, [a, symbol, tf, notify]);

  const handleVoiceAction = useCallback(async (action: AssistantAction) => {
    switch (action.type) {
      case "SET_MARKET": {
        setSymbol(action.symbol);
        const cat = instrument(action.symbol).category;
        setMarketCat((prev) => (prev === "all" || prev === cat ? prev : cat));
        setTf(action.timeframe);
        if (action.openDesk) {
          setView("desk");
          window.scrollTo({ top: 0, behavior: "smooth" });
        }
        break;
      }
      case "SET_VIEW":
        if (action.view === "scanner" && action.category) setScannerCat(action.category);
        setView(action.view);
        window.scrollTo({ top: 0, behavior: "smooth" });
        break;
      case "ADD_ALERT":
        await addAlert(action.price, action.note, action.symbol, action.refPrice);
        break;
      case "SAVE_TRADE":
        await saveTrade(action.trade);
        break;
      case "PIN_READ":
        await pinRead({
          symbol: action.symbol, timeframe: action.timeframe, bias: action.bias,
          confidence: action.confidence, grade: action.grade, price: action.price, summary: action.summary,
        });
        break;
      case "COPY_PLAN":
        try { await navigator.clipboard?.writeText(action.text); } catch { /* clipboard blocked */ }
        notify("Plan copied — paste it into your notes before you touch the order ticket.");
        break;
      case "SET_RISK":
        setRiskPct(clamp(action.riskPct, 0.25, 3));
        notify(`Risk per trade updated to ${action.riskPct}%.`);
        break;
      case "SET_ACCOUNT":
        setAccount(clamp(action.account, 100, 10_000_000));
        notify(`Account size updated to ${fmtUsd(action.account)}.`);
        break;
      case "SET_ENTRY_MODE":
        setEntryMode(action.mode);
        break;
      case "SET_OVERLAY":
        setOverlays((o) => ({ ...o, [action.key]: action.value === "toggle" ? !o[action.key] : action.value }));
        break;
      case "REFRESH":
        setReload((r) => r + 1);
        break;
    }
  }, [addAlert, saveTrade, pinRead, notify]);

  const ask = (raw: string) => {
    const q = raw.trim();
    if (!q || !a || thinking) return;
    setMessages((m) => [...m, { role: "user", text: q }]);
    setQuestion(""); setThinking(true);
    const reply = answerQuestion(q, a, mtf, account, riskPct);
    setTimeout(() => {
      setMessages((m) => [...m, { role: "ai", text: reply }]);
      setThinking(false);
      setTimeout(() => chatRef.current?.scrollTo({ top: chatRef.current.scrollHeight, behavior: "smooth" }), 60);
    }, 480);
  };

  const biasColor = !a ? "text-zinc-300" : a.bias === "LONG" ? "text-emerald-300" : a.bias === "SHORT" ? "text-red-300" : "text-amber-200";
  const htf = mtf.filter((m) => ["15m", "1h", "4h"].includes(m.timeframe));
  const htfAgree = a ? htf.filter((m) => m.lean === a.lean).length : 0;
  const bookMax = book ? Math.max(...[...book.bids, ...book.asks].map((x) => x[1]), 1) : 1;
  const bidTot = book?.bids.reduce((x, b) => x + b[1], 0) ?? 0, askTot = book?.asks.reduce((x, b) => x + b[1], 0) ?? 0;

  const activeInst = instrument(symbol);
  const catTabs: { id: MarketCategory | "all"; label: string }[] = [
    { id: "all", label: "All" },
    { id: "crypto", label: "Crypto" },
    { id: "deriv", label: "Deriv" },
    { id: "forex", label: "Forex" },
    { id: "indices", label: "Indices" },
  ];
  // Deferred search keeps keystrokes at 60fps while the list filters when idle.
  const deferredSearch = useDeferredValue(search);
  const deferredPickerSearch = useDeferredValue(pickerSearch);
  const visibleTickers = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return tickers.filter((t) => {
      const cat = t.category ?? instrument(t.symbol).category;
      if (marketCat !== "all" && cat !== marketCat) return false;
      if (q && !`${t.label} ${t.name} ${t.symbol}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [tickers, marketCat, deferredSearch]);
  const pickerTickers = useMemo(() => {
    const base = tickers.length
      ? tickers
      : INSTRUMENTS.map((i) => ({
          symbol: i.symbol, label: i.label, short: i.short, name: i.name, category: i.category,
          provider: i.provider, hasOrderBook: i.hasOrderBook, decimals: i.decimals, costBps: i.costBps,
          price: i.base, change24h: 0, high: i.base, low: i.base, volume: 0, spark: [], source: i.provider === "binance" ? "BINANCE" : i.provider === "deriv" ? "DERIV" : "SIM",
        }));
    const q = deferredPickerSearch.trim().toLowerCase();
    return base.filter((t) => {
      const cat = t.category ?? instrument(t.symbol).category;
      if (pickerCat !== "all" && cat !== pickerCat) return false;
      if (q && !`${t.label} ${t.name} ${t.symbol}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [tickers, pickerCat, deferredPickerSearch]);

  const nav: { id: View; label: string; icon: React.ReactNode }[] = [
    { id: "desk", label: "Desk", icon: <LayoutGrid size={14} /> },
    { id: "scanner", label: "Scanner", icon: <Radar size={14} /> },
    { id: "lab", label: "Backtest", icon: <FlaskConical size={14} /> },
    { id: "journal", label: `Journal${trades.filter((t) => t.status === "OPEN").length ? ` · ${trades.filter((t) => t.status === "OPEN").length}` : ""}`, icon: <BookOpen size={14} /> },
    { id: "agents", label: "Agents", icon: <Bot size={14} /> },
  ];

  return (
    <div className="min-h-screen cyber-canvas-bg font-sans text-zinc-200">
      {/* ---------- Ambient 3D Engine (recessed, non-interactive, behind every panel) ---------- */}
      <Landing />
      <GlassLight />
      <EngineCore3D bias={a?.bias ?? null} atrPct={a?.ind.atrPct ?? null} />

      <div className="relative z-10">
        {/* ---------- Header ---------- */}
      <header className="sticky top-0 z-40 border-b border-white/[.08] glass backdrop-blur-xl">
        <div className="scene-3d mx-auto flex h-[56px] max-w-[1720px] items-center gap-2.5 px-5 sm:px-7">
          <button onClick={() => setView("desk")} className="flex shrink-0 items-center gap-2.5 group">
            <span className="grid h-8 w-8 place-items-center rounded-lg border border-cyan-400/40 bg-gradient-to-br from-cyan-500/20 to-teal-500/10 font-display text-base font-bold text-cyan-300 shadow-[0_0_16px_rgba(0,240,255,0.2)] transition group-hover:border-cyan-400/70 group-hover:shadow-[0_0_24px_rgba(0,240,255,0.35)]">
              T<span className="-ml-0.5 text-[9px] text-cyan-400">╱</span>
            </span>
            <span className="text-left leading-none">
              <span className="flex items-center gap-1.5 font-display text-[15px] font-extrabold tracking-[.12em] text-zinc-50">
                TALON <span className="rounded border border-cyan-500/20 bg-cyan-500/[.06] px-1 py-0.2 font-mono text-[8px] font-medium tracking-normal text-cyan-300">HUD v2</span>
              </span>
              <span className="mt-0.5 hidden font-mono text-[8px] uppercase tracking-[.1em] text-zinc-400 sm:block">Scalper intelligence</span>
            </span>
          </button>

          {/* Compact market selector dropdown (Crypto | Deriv | Forex | Indices) */}
          <div ref={pickerRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => setPickerOpen((o) => !o)}
              aria-expanded={pickerOpen}
              aria-label="Select market instrument"
              className="flex items-center gap-2 rounded-lg border border-white/[.09] glass px-2.5 py-1.5 font-mono text-[11px] transition hover:border-cyan-400/50"
            >
              <span className={`h-1.5 w-1.5 rounded-full ${source === "BINANCE" ? "bg-emerald-400" : source === "DERIV" ? "bg-cyan-400" : source === "YAHOO" ? "bg-violet-400" : source === "SIM" ? "bg-amber-500" : "bg-zinc-500"}`} />
              <span className="font-bold text-zinc-100">{activeInst.label}</span>
              {a && <span className="hidden tabular-nums text-zinc-400 sm:inline">{fmtPrice(a.price, symbol)}</span>}
              <ChevronDown size={12} className={`text-zinc-400 transition ${pickerOpen ? "rotate-180 text-cyan-300" : ""}`} />
            </button>
            {pickerOpen && (
              <div className="voice-pop absolute left-0 top-[calc(100%+6px)] z-50 w-[min(340px,calc(100vw-1.5rem))] overflow-hidden rounded-xl border border-cyan-500/25 glass shadow-[0_24px_60px_rgba(0,0,0,0.85)] backdrop-blur-xl">
                <div className="border-b border-white/[.07] p-2">
                  <div className="relative">
                    <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500" />
                    <input
                      autoFocus
                      value={pickerSearch}
                      onChange={(e) => setPickerSearch(e.target.value)}
                      placeholder={`Search ${INSTRUMENTS.length} markets (V75, EUR/USD, US30…)`}
                      className="w-full rounded-md border border-white/[.08] glass py-1.5 pl-7 pr-2.5 font-mono text-[11px] text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-cyan-400/60"
                    />
                  </div>
                  <div className="mt-1.5 grid grid-cols-5 gap-1">
                    {catTabs.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => setPickerCat(c.id)}
                        className={`rounded py-1 font-mono text-[9px] font-bold uppercase tracking-wider transition ${
                          pickerCat === c.id
                            ? "border border-cyan-400/40 bg-cyan-500/20 text-cyan-200"
                            : "border border-white/[.06] glass-soft text-zinc-400 hover:text-white"
                        }`}
                      >
                        {c.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="max-h-[320px] overflow-y-auto">
                  {pickerTickers.map((t) => (
                    <button
                      key={t.symbol}
                      type="button"
                      onClick={() => { openDesk(t.symbol); setPickerSearch(""); }}
                      className={`flex w-full items-center gap-2.5 border-b border-white/[.04] px-3 py-2 text-left transition hover:bg-white/[.075] ${
                        t.symbol === symbol ? "bg-cyan-500/10" : ""
                      }`}
                    >
                      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${t.source === "BINANCE" ? "bg-emerald-400" : t.source === "DERIV" ? "bg-cyan-400" : t.source === "YAHOO" ? "bg-violet-400" : "bg-amber-400"}`} />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <b className="font-mono text-xs text-zinc-100">{t.label}</b>
                          <span className="truncate font-mono text-[9px] text-zinc-500">{t.name}</span>
                        </span>
                      </span>
                      <span className="font-mono text-[11px] tabular-nums text-zinc-200">
                        {fmtPrice(t.symbol === symbol && a ? a.price : t.price, t.symbol)}
                      </span>
                      <span className={`w-12 text-right font-mono text-[10px] font-bold tabular-nums ${t.change24h >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                        {fmtPct(t.change24h, 1)}
                      </span>
                    </button>
                  ))}
                  {!pickerTickers.length && (
                    <p className="px-3 py-6 text-center font-mono text-[11px] text-zinc-500">No matching market.</p>
                  )}
                </div>
              </div>
            )}
          </div>

          <nav className="mx-auto flex rounded-lg border border-white/[.07] glass p-0.5 shadow-inner">
            {nav.map((n) => (
              <button
                key={n.id}
                onClick={() => setView(n.id)}
                style={view === n.id ? { transform: "translateZ(14px)" } : undefined}
                className={`relative flex items-center gap-1.5 rounded-md px-3 py-1.5 font-mono text-[11.5px] font-semibold transition ${
                  view === n.id
                    ? "bg-cyan-500/15 text-cyan-200 border border-cyan-400/30 shadow-[0_0_12px_rgba(0,240,255,0.15)]"
                    : "text-zinc-400 hover:text-zinc-200 hover:bg-white/[.075]"
                }`}
              >
                {n.icon}
                <span className="hidden md:inline">{n.label}</span>
              </button>
            ))}
          </nav>
          <div className="flex shrink-0 items-center gap-3">
            {/* secondary telemetry (UTC + session) now lives in the chart meta strip */}
            {marketClosed && source !== "SIM" && (
              <span
                title="This venue is between sessions. Showing the last real closing candles."
                className="hidden items-center gap-1 rounded-md border border-amber-400/30 bg-amber-400/10 px-2 py-1 font-mono text-[9px] font-bold tracking-[.08em] text-amber-200 sm:flex"
              >
                CLOSED · LAST SESSION
              </span>
            )}
            {source === "YAHOO" && feedAgeSec !== null && feedAgeSec > 180 && !marketClosed && (
              <span
                title="Yahoo Finance commodity feed is real market data but delayed by roughly 10 minutes."
                className="hidden items-center gap-1 rounded-md border border-violet-400/30 bg-violet-500/10 px-2 py-1 font-mono text-[9px] font-bold tracking-[.08em] text-violet-200 sm:flex"
              >
                DELAY ~{Math.max(1, Math.round(feedAgeSec / 60))}M
              </span>
            )}
            <span
              style={{ transform: "translateZ(10px)" }}
              title={
                source === "BINANCE"
                  ? wsLive ? "Live Binance WebSocket kline stream + L2 depth" : "Live Binance REST market feed (polling)"
                  : source === "DERIV"
                  ? wsLive ? "Live Deriv Options WebSocket OHLC stream (CLV proxy flow)" : "Live Deriv Options market feed (polling)"
                  : source === "YAHOO"
                  ? "Yahoo Finance real market data (WTI crude primary feed)"
                  : source === "SIM"
                  ? "All live venues unreachable — deterministic simulation fallback"
                  : "Connecting to market feed"
              }
              className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-mono text-[9px] font-bold tracking-[.08em] ${
                source === "BINANCE"
                  ? "border-emerald-400/35 bg-emerald-500/10 text-emerald-300 shadow-[0_0_10px_rgba(46,230,168,0.15)]"
                  : source === "DERIV"
                  ? "border-cyan-400/40 bg-cyan-500/10 text-cyan-200 shadow-[0_0_10px_rgba(0,240,255,0.18)]"
                  : source === "YAHOO"
                  ? "border-violet-400/40 bg-violet-500/10 text-violet-200 shadow-[0_0_10px_rgba(167,139,250,0.18)]"
                  : source === "SIM"
                  ? "border-amber-400/30 bg-amber-400/10 text-amber-200"
                  : "border-white/10 glass-soft text-zinc-400"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  source === "BINANCE"
                    ? `${wsLive ? "live-dot " : ""}bg-emerald-400`
                    : source === "DERIV"
                    ? `${wsLive ? "cyan-dot " : ""}bg-cyan-400`
                    : source === "YAHOO"
                    ? "bg-violet-400"
                    : source === "SIM"
                    ? "bg-amber-400"
                    : "animate-pulse bg-zinc-400"
                }`}
              />
              {feedBadgeLabel(source)}
              {source !== "SIM" && source !== "" && <span className="opacity-60">{wsLive ? "· TICKS" : "· LIVE"}</span>}
            </span>
            <FeedHealth />
          </div>
        </div>
      </header>

      {/* ---------- Ticker tape ---------- */}
      <div className="overflow-hidden border-b border-white/[.06] glass backdrop-blur-sm">
        {tickers.length ? (
          <div className="tape-track flex w-max">
            {[...tickers, ...tickers].map((t, i) => (
              <button
                key={i}
                onClick={() => openDesk(t.symbol)}
                className="flex items-center gap-2 border-r border-white/[.05] px-3.5 py-1.5 font-mono text-[11px] tabular-nums transition hover:bg-white/[.075]"
              >
                <span className="font-bold text-zinc-300">{t.short}</span>
                <span className="text-zinc-100">{fmtPrice(t.symbol === symbol && a ? a.price : t.price, t.symbol)}</span>
                <span className={`font-semibold ${t.change24h >= 0 ? "text-emerald-400" : "text-rose-400"}`}>{fmtPct(t.change24h)}</span>
              </button>
            ))}
          </div>
        ) : (
          <p className="px-4 py-1.5 font-mono text-[11px] text-zinc-600">Connecting telemetry to the market feed…</p>
        )}
      </div>

      {view === "scanner" && <Scanner initialCategory={scannerCat} onOpen={(s, t) => openDesk(s, t)} />}
      {view === "lab" && <Lab symbol={symbol} setSymbol={setSymbol} tf={tf} setTf={setTf} />}
      {view === "journal" && <Journal trades={trades} setTrades={setTrades} alerts={alerts} setAlerts={setAlerts} reads={reads} tickers={tickers} notify={notify} goDesk={() => setView("desk")} onOpen={(s) => openDesk(s)} />}
      {view === "agents" && <AgentsView notify={notify} onOpenMarket={(s, t) => openDesk(s, t)} />}

      {view === "desk" && (
        <main className="view-3d scene-3d mx-auto max-w-[1720px] px-5 pb-24 sm:px-7">
          <div className="flex flex-wrap items-center justify-between gap-3 py-3 border-b border-white/[.05] mb-3">
            <div>
              <h1 className="display-tight font-display text-[22px] font-extrabold leading-tight text-zinc-50 sm:text-[26px]">
                Telemetry Desk · <span className="text-cyan-400">Order Flow &amp; Plan Zones</span>
              </h1>
              <p className="mt-0.5 max-w-2xl text-[12px] text-zinc-400">
                Seven real-time engines score trend, structure, taker delta, and VWAP location. Pullback limit zones are drawn before entry — never chase extended legs.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setView("scanner")}
                className="flex items-center gap-1.5 rounded-lg border border-white/10 glass-soft px-3 py-1.5 font-mono text-xs font-semibold text-zinc-200 transition hover:border-cyan-400/50 hover:text-cyan-300"
              >
                <Radar size={13} className="text-cyan-400" /> Scanner
              </button>
              <button
                onClick={() => setView("agents")}
                className="flex items-center gap-1.5 rounded-lg border border-white/10 glass-soft px-3 py-1.5 font-mono text-xs font-semibold text-zinc-200 transition hover:border-cyan-400/50 hover:text-cyan-300"
              >
                <Bot size={13} className="text-cyan-400" /> Agent Lab
              </button>
              <a
                href="#analyst"
                className="flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-cyan-400 to-teal-400 px-3.5 py-1.5 font-mono text-xs font-bold text-slate-950 shadow-[0_0_16px_rgba(0,240,255,0.25)] transition hover:brightness-110"
              >
                <Brain size={13} /> Ask Analyst
              </a>
            </div>
          </div>

          {/* mobile / tablet category tabs + instrument picker */}
          <div className="mb-4 space-y-2 xl:hidden">
            <div className="no-scrollbar flex gap-1 overflow-x-auto">
              {catTabs.map((c) => (
                <button
                  key={c.id}
                  onClick={() => setMarketCat(c.id)}
                  className={`shrink-0 rounded-md border px-2.5 py-1 font-mono text-[9.5px] font-bold uppercase tracking-wider transition ${
                    marketCat === c.id
                      ? "border-cyan-400/50 bg-cyan-500/15 text-cyan-200"
                      : "border-white/[.08] glass text-zinc-400"
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>
            <div className="no-scrollbar flex gap-1.5 overflow-x-auto pb-1">
              {visibleTickers.map((t) => (
                <button
                  key={t.symbol}
                  onClick={() => selectMarket(t.symbol)}
                  className={`shrink-0 rounded-lg border px-3 py-1.5 text-left transition ${
                    symbol === t.symbol
                      ? "border-cyan-400/60 bg-cyan-500/15 text-cyan-200 shadow-[0_0_12px_rgba(0,240,255,0.15)]"
                      : "border-white/[.08] glass text-zinc-300 hover:border-white/20"
                  }`}
                >
                  <span className="flex items-center gap-1 font-mono text-[11px] font-bold">
                    <span className={`h-1.5 w-1.5 rounded-full ${t.source === "BINANCE" ? "bg-emerald-400" : t.source === "DERIV" ? "bg-cyan-400" : t.source === "YAHOO" ? "bg-violet-400" : "bg-amber-400"}`} />
                    {t.label}
                  </span>
                  <span className={`font-mono text-[10px] tabular-nums ${t.change24h >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                    {fmtPrice(t.symbol === symbol && a ? a.price : t.price, t.symbol)} · {fmtPct(t.change24h, 1)}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div className="preserve-3d grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_372px] xl:grid-cols-[248px_minmax(0,1fr)_386px]">
            {/* ---------- Watchlist ---------- */}
            <aside className="sticky top-[68px] hidden space-y-4 xl:block">
              <Panel
                title="Markets"
                sub={`${INSTRUMENTS.length} live markets · Crypto · Deriv · FX · Indices`}
                pad={false}
              >
                <div className="space-y-1.5 border-b border-white/[.06] p-2">
                  <div className="grid grid-cols-5 gap-0.5 rounded-md border border-white/[.06] glass p-0.5">
                    {catTabs.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => setMarketCat(c.id)}
                        className={`rounded py-1 font-mono text-[8.5px] font-bold uppercase tracking-tight transition ${
                          marketCat === c.id
                            ? "bg-cyan-500/20 text-cyan-200 border border-cyan-400/35"
                            : "text-zinc-500 hover:text-zinc-200"
                        }`}
                      >
                        {c.label}
                      </button>
                    ))}
                  </div>
                  <div className="relative">
                    <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500" />
                    <input
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Filter V75, EUR/USD, BTC…"
                      className="w-full rounded-md border border-white/[.08] glass py-1.5 pl-7 pr-2.5 font-mono text-[11px] text-zinc-100 outline-none transition placeholder:text-zinc-600 focus:border-cyan-400/60"
                    />
                  </div>
                </div>
                <div className="max-h-[calc(100vh-330px)] overflow-y-auto">
                  {!tickers.length && Array.from({ length: 8 }).map((_, i) => (
                    <div key={i} className="m-2 h-11 animate-pulse rounded-lg glass-soft" />
                  ))}
                  {visibleTickers.map((t) => (
                    <button
                      key={t.symbol}
                      onClick={() => selectMarket(t.symbol)}
                      className={`relative flex w-full items-center gap-2 border-b border-white/[.04] px-2.5 py-2 text-left transition hover:bg-white/[.075] ${
                        symbol === t.symbol ? "bg-cyan-500/[.08]" : ""
                      }`}
                    >
                      {symbol === t.symbol && (
                        <span className="absolute inset-y-0 left-0 w-[2px] bg-cyan-400 shadow-[0_0_8px_rgba(0,240,255,0.7)]" />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1">
                          <span
                            title={feedBadgeLabel(t.source)}
                            className={`h-1.5 w-1.5 shrink-0 rounded-full ${t.source === "BINANCE" ? "bg-emerald-400" : t.source === "DERIV" ? "bg-cyan-400" : t.source === "YAHOO" ? "bg-violet-400" : "bg-amber-400"}`}
                          />
                          <b className="truncate font-display text-[12px] font-bold text-zinc-100">{t.label}</b>
                        </span>
                        <span className="mt-0.5 block font-mono text-[10.5px] tabular-nums text-zinc-300">
                          {fmtPrice(t.symbol === symbol && a ? a.price : t.price, t.symbol)}
                        </span>
                      </span>
                      <Spark data={t.spark} w={42} h={18} />
                      <span
                        className={`w-[46px] text-right font-mono text-[10px] font-bold tabular-nums ${
                          t.change24h >= 0 ? "text-emerald-400" : "text-rose-400"
                        }`}
                      >
                        {fmtPct(t.change24h, 1)}
                      </span>
                    </button>
                  ))}
                  {tickers.length > 0 && !visibleTickers.length && (
                    <p className="px-3 py-6 text-center font-mono text-[10.5px] text-zinc-500">No matches in this tab.</p>
                  )}
                </div>
              </Panel>
              {a && (
                <Panel title="Session Context">
                  <p className="font-display text-[14px] font-bold text-zinc-50">{a.session.name}</p>
                  <p
                    className={`mt-1 inline-block rounded border px-2 py-0.5 font-mono text-[8.5px] font-bold tracking-widest ${
                      a.session.quality === "Prime" || a.session.quality === "Good"
                        ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-300"
                        : "border-amber-400/30 bg-amber-400/10 text-amber-200"
                    }`}
                  >
                    {a.session.quality.toUpperCase()} LIQUIDITY
                  </p>
                  <p className="mt-2 text-xs leading-relaxed text-zinc-400">{a.session.note}</p>
                  <div className="mt-3 space-y-1.5 border-t border-white/[.06] pt-2.5 font-mono text-[10.5px] tabular-nums text-zinc-400">
                    <p className="flex justify-between">
                      <span className="text-zinc-500">Alerts armed</span>
                      <b className="text-zinc-200">{alerts.filter((x) => x.active).length}</b>
                    </p>
                    <p className="flex justify-between">
                      <span className="text-zinc-500">Open paper trades</span>
                      <b className="text-zinc-200">{trades.filter((t) => t.status === "OPEN").length}</b>
                    </p>
                    <p className="flex justify-between">
                      <span className="text-zinc-500">Risk per idea</span>
                      <b className="text-cyan-300 font-semibold">{riskPct}% · {fmtUsd((account * riskPct) / 100)}</b>
                    </p>
                  </div>
                </Panel>
              )}
            </aside>

            {/* ---------- Centre ---------- */}
            <div className="min-w-0 space-y-3">
              <section className="chart-flat overflow-hidden rounded-xl border border-white/[.09] glass shadow-[0_8px_32px_rgba(0,0,0,0.6)]">
                <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-white/[.06] bg-gradient-to-r from-cyan-500/[.03] via-transparent to-transparent px-4 py-2.5">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="font-display text-[22px] font-bold leading-none tracking-tight text-zinc-50">
                        {instrument(symbol).label}
                      </h2>
                      <span className="font-mono text-[11px] text-zinc-400">{instrument(symbol).name}</span>
                      {a && <BiasBadge bias={a.bias} grade={a.grade} />}
                    </div>
                    <div className="mt-1 flex flex-wrap items-baseline gap-x-3 font-mono">
                      <span
                        className={`price-hero inline-block rounded-md px-1 font-mono text-[26px] font-bold leading-none tabular-nums ${
                          candles.length && candles[candles.length - 1].c >= candles[candles.length - 1].o
                            ? "text-emerald-400 drop-shadow-[0_0_8px_rgba(46,230,168,0.25)]"
                            : "text-rose-400 drop-shadow-[0_0_8px_rgba(255,80,101,0.25)]"
                        } ${pricePulse.pulse ? "tick-pulse" : ""}`}
                      >
                        {a ? fmtPrice(a.price, symbol) : "—"}
                      </span>
                      {ticker && (
                        <span
                          className={`flex items-center text-xs font-bold tabular-nums ${
                            ticker.change24h >= 0 ? "text-emerald-400" : "text-rose-400"
                          }`}
                        >
                          {ticker.change24h >= 0 ? <ArrowUpRight size={13} /> : <ArrowDownRight size={13} />}
                          {fmtPct(ticker.change24h)}
                          <span className="ml-1 font-normal text-zinc-500">24h</span>
                        </span>
                      )}
                      {bidTot + askTot > 0 ? (
                        <span className="text-[10.5px] tabular-nums text-zinc-400">
                          book <b className="text-cyan-300 font-semibold">{((bidTot / (bidTot + askTot)) * 100).toFixed(0)}%</b> bids
                        </span>
                      ) : a ? (
                        <span className="rounded border border-cyan-400/25 bg-cyan-500/[.06] px-1.5 py-0.2 font-mono text-[9px] font-bold tracking-wider text-cyan-200 tabular-nums">
                          PROXY FLOW {(50 + a.ind.deltaPct / 2).toFixed(0)}% BUY
                        </span>
                      ) : null}
                    </div>
                  </div>
                  {ticker && (
                    <div className="hidden gap-4 font-mono text-[10.5px] tabular-nums lg:flex">
                      {[
                        ["24H HIGH", fmtPrice(ticker.high, symbol)],
                        ["24H LOW", fmtPrice(ticker.low, symbol)],
                        [activeInst.hasOrderBook ? "24H VOLUME" : "24H TICKS", activeInst.hasOrderBook ? fmtUsd(ticker.volume) : Math.round(ticker.volume).toLocaleString("en-US")],
                        ["ATR " + tf.toUpperCase(), a ? `${a.ind.atrPct.toFixed(2)}%` : "—"],
                        ["SESSION", a ? a.session.quality : "—"],
                        ["UTC", <UtcClock key="utc" />],
                      ].map(([k, v], i) => (
                        <div key={i}>
                          <p className="text-[8px] uppercase tracking-[.1em] text-zinc-400">{k}</p>
                          <p className="mt-0.5 font-bold text-zinc-200">{v}</p>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="ml-auto flex items-center gap-2.5">
                    <CandleCountdown tf={tf} />
                    <button
                      aria-label="Refresh feed"
                      onClick={() => setReload((r) => r + 1)}
                      className="grid h-8 w-8 place-items-center rounded-lg border border-white/10 text-zinc-400 transition hover:border-cyan-400/50 hover:text-cyan-300"
                    >
                      <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 border-b border-white/[.06] glass px-3 py-1.5">
                  <div className="flex rounded-md border border-white/[.06] glass p-0.5">
                    {TIMEFRAMES.map((t) => (
                      <button
                        key={t.id}
                        onClick={() => setTf(t.id)}
                        title={t.role}
                        className={`rounded px-2.5 py-1 font-mono text-[11px] font-bold transition ${
                          tf === t.id
                            ? "bg-cyan-500/20 text-cyan-200 border border-cyan-400/40 shadow-[0_0_8px_rgba(0,240,255,0.2)]"
                            : "text-zinc-400 hover:text-white"
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                  <span className="hidden font-mono text-[9.5px] uppercase tracking-wider text-zinc-400 md:inline">
                    {TIMEFRAMES.find((t) => t.id === tf)?.role}
                  </span>
                  <div className="ml-auto flex flex-wrap gap-1">
                    {(
                      [
                        ["signals", "BUY/SELL"],
                        ["ema", "EMA 9/21/50"],
                        ["vwap", "VWAP"],
                        ["bb", "Bollinger"],
                        ["levels", "Levels"],
                        ["smc", "SMC"],
                        ["plan", "Trade plan"],
                      ] as [keyof Overlays, string][]
                    ).map(([k, l]) => (
                      <button
                        key={k}
                        onClick={() => setOverlays((o) => ({ ...o, [k]: !o[k] }))}
                        className={`rounded border px-2 py-0.5 font-mono text-[9.5px] font-bold transition ${
                          overlays[k]
                            ? "border-cyan-400/50 bg-cyan-500/15 text-cyan-200 shadow-[0_0_8px_rgba(0,240,255,0.15)]"
                            : "border-white/[.08] text-zinc-500 hover:text-zinc-300"
                        }`}
                      >
                        {l}
                      </button>
                    ))}
                  </div>
                </div>
                {error ? (
                  <div className="grid place-items-center px-6 py-20 text-center">
                    <TriangleAlert className="text-amber-400" />
                    <h3 className="mt-2.5 font-display text-base font-bold text-zinc-50">Telemetry Link Interrupted</h3>
                    <p className="mt-1 max-w-sm text-xs text-zinc-400">{error}. Reconnect to resume live streaming.</p>
                    <button
                      onClick={() => setReload((r) => r + 1)}
                      className="mt-3.5 rounded-lg bg-cyan-400 px-3.5 py-2 font-mono text-xs font-bold text-black"
                    >
                      Reconnect Link
                    </button>
                  </div>
                ) : !a ? (
                  <div className="grid h-[572px] place-items-center">
                    <div className="text-center">
                      <Loader2 className="mx-auto animate-spin text-cyan-400" size={24} />
                      <p className="mt-3 font-mono text-[10px] uppercase tracking-[.1em] text-zinc-500">
                        Synchronizing 320 candles · executing 7 engines
                      </p>
                    </div>
                  </div>
                ) : (
                  <Chart
                    candles={candles}
                    a={a}
                    overlays={overlays}
                    alerts={alerts
                      .filter((x) => x.active && x.symbol === symbol)
                      .map((x) => ({ id: x.id, price: x.price, condition: x.condition, note: x.note }))}
                    onAddAlert={(price, note) => void addAlert(price, note)}
                  />
                )}
              </section>

              {a && <>
                {/* indicator strip - Cyber HUD Telemetry matrix */}
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 min-[1550px]:grid-cols-8">
                  {[
                    { k: "RSI 14", v: a.ind.rsi.toFixed(0), n: a.ind.rsi >= 70 ? "STRETCHED UP" : a.ind.rsi <= 30 ? "WASHED OUT" : a.ind.rsi > 50 ? "BULLS LEAD" : "BEARS LEAD", c: a.ind.rsi >= 70 || a.ind.rsi <= 30 ? "text-amber-300" : "text-zinc-100" },
                    { k: "MACD HIST", v: signed(a.ind.macdHist / a.ind.atr), n: a.ind.macdHist >= 0 ? "× ATR · POSITIVE" : "× ATR · NEGATIVE", c: a.ind.macdHist >= 0 ? "text-emerald-400" : "text-rose-400" },
                    { k: "ADX 14", v: a.ind.adx.toFixed(0), n: a.ind.adx >= 27 ? "TREND REGIME" : a.ind.adx >= 18 ? "DEVELOPING" : "CHOPPING", c: a.ind.adx >= 27 ? "text-cyan-300" : "text-zinc-200" },
                    { k: "+DI / −DI", v: `${a.ind.plusDI.toFixed(0)}/${a.ind.minusDI.toFixed(0)}`, n: a.ind.plusDI > a.ind.minusDI ? "BUY POWER" : "SELL POWER", c: "text-zinc-200" },
                    { k: a.flowMode === "proxy" ? "PROXY DELTA" : "TAKER DELTA", v: `${signed(a.ind.deltaPct, 0)}%`, n: a.flowMode === "proxy" ? "CLV × TICK VOL" : "12-BAR FLOW", c: a.ind.deltaPct >= 0 ? "text-emerald-400" : "text-rose-400" },
                    { k: a.flowMode === "proxy" ? "TICK ACTIVITY" : "VOLUME RATIO", v: `${a.ind.volumeRatio.toFixed(2)}×`, n: a.ind.volumeRatio > 1.4 ? "EXPANSION" : a.ind.volumeRatio < .7 ? "QUIET TAPE" : "AVERAGE", c: a.ind.volumeRatio > 1.4 ? "text-cyan-300" : "text-zinc-200" },
                    { k: "VWAP DIST", v: `${signed(a.ind.vwapDist, 1)}A`, n: "ATR FROM VWAP", c: Math.abs(a.ind.vwapDist) > 2 ? "text-amber-300" : "text-zinc-200" },
                    { k: "STOCH / BB", v: `${a.ind.stochK.toFixed(0)}`, n: a.squeeze ? "BB SQUEEZED" : `BB %B ${(a.ind.bbPctB * 100).toFixed(0)}%`, c: a.squeeze ? "text-cyan-300 font-bold" : "text-zinc-200" },
                  ].map((x) => (
                    <KpiTile key={x.k} label={x.k} value={x.v} note={x.n} tone={x.c} />
                  ))}
                </div>

                {/* Progressive disclosure tabs */}
                <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-white/[.07] glass p-1">
                  {[
                    { id: "all", label: "Full Stack" },
                    { id: "matrix", label: "Seven Engines" },
                    { id: "mtf", label: "MTF Confluence" },
                    { id: "flow", label: "Order Flow & S/R" },
                    { id: "analyst", label: "AI Terminal" },
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      onClick={() => setDeskTab(tab.id as typeof deskTab)}
                      className={`rounded px-3 py-1 font-mono text-[11px] font-semibold transition ${
                        deskTab === tab.id
                          ? "bg-cyan-500/15 text-cyan-200 border border-cyan-400/30 shadow-[0_0_8px_rgba(0,240,255,0.15)]"
                          : "text-zinc-400 hover:text-zinc-200 hover:bg-white/[.075]"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                  <span className="ml-auto font-mono text-[9.5px] uppercase tracking-wider text-zinc-600 hidden sm:inline px-2">
                    {deskTab === "all" ? "Expanded View" : `Viewing ${deskTab.toUpperCase()}`}
                  </span>
                </div>

                {/* evidence */}
                {(deskTab === "all" || deskTab === "matrix") && (
                  <Panel
                    title="Engine Evidence Matrix"
                    sub="Weighted score −100 (short) to +100 (long). Click any engine for granular diagnostics."
                    right={<span className="font-mono text-[11px] tabular-nums text-zinc-300">TOTAL SCORE <b className={biasColor}>{signed(a.score, 0)}/100</b></span>}
                    pad={false}
                  >
                    {a.components.map((c) => (
                      <div key={c.key} className="border-b border-white/[.04] last:border-0 transition hover:bg-white/[.075]">
                        <button
                          onClick={() => setOpenComp(openComp === c.key ? null : c.key)}
                          className="grid w-full grid-cols-[1fr_auto] items-center gap-3 px-4 py-2.5 text-left sm:grid-cols-[190px_1fr_170px_56px_18px]"
                        >
                          <span>
                            <span className="block font-mono text-[12.5px] font-semibold text-zinc-100">{c.name}</span>
                            <span className="font-mono text-[8.5px] uppercase tracking-wider text-zinc-500">{c.weight}% WEIGHT</span>
                          </span>
                          <span className="hidden sm:block"><ScoreBar score={c.score} height="h-1.5" /></span>
                          <span className="hidden truncate font-mono text-[10px] text-zinc-400 sm:block">{c.reading}</span>
                          <span className={`text-right font-mono text-xs font-bold tabular-nums ${c.score > 10 ? "text-emerald-400" : c.score < -10 ? "text-rose-400" : "text-zinc-400"}`}>
                            {signed(c.score, 0)}
                          </span>
                          <ChevronDown size={13} className={`hidden text-zinc-500 transition sm:block ${openComp === c.key ? "rotate-180 text-cyan-300" : ""}`} />
                        </button>
                        {openComp === c.key && (
                          <div className="rise mx-4 mb-3 rounded-lg border border-cyan-500/20 glass px-3.5 py-2.5 text-[12px] leading-relaxed text-zinc-300 shadow-inner">
                            {c.detail}
                          </div>
                        )}
                      </div>
                    ))}
                    <div className="grid gap-2.5 p-3.5 md:grid-cols-2">
                      <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/[.03] p-3">
                        <p className="flex items-center gap-1.5 font-mono text-[9px] font-bold uppercase tracking-[.1em] text-emerald-400">
                          <Check size={11} /> Confluence Drivers (For {a.lean})
                        </p>
                        <ul className="mt-1.5 space-y-1.5 text-[11.5px] leading-relaxed text-zinc-300">
                          {(a.driversFor.length ? a.driversFor : ["No engine is demonstrating strong conviction for this direction."]).map((d, i) => (
                            <li key={i} className="flex gap-1.5">
                              <span className="text-emerald-400">›</span>
                              <span>{d}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                      <div className="rounded-lg border border-rose-500/20 bg-rose-500/[.03] p-3">
                        <p className="flex items-center gap-1.5 font-mono text-[9px] font-bold uppercase tracking-[.1em] text-rose-400">
                          <X size={11} /> Opposing Pressures
                        </p>
                        <ul className="mt-1.5 space-y-1.5 text-[11.5px] leading-relaxed text-zinc-300">
                          {(a.driversAgainst.length ? a.driversAgainst : ["No active engine conflict detected — caution on over-sizing."]).map((d, i) => (
                            <li key={i} className="flex gap-1.5">
                              <span className="text-rose-400">›</span>
                              <span>{d}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  </Panel>
                )}

                {/* MTF */}
                {(deskTab === "all" || deskTab === "mtf") && (
                  <Panel
                    title="Multi-Timeframe Confluence Grid"
                    sub="Higher timeframe filters override execution clocks. Click any row to load that timeframe."
                    right={
                      htf.length ? (
                        <span className={`rounded border px-2 py-0.5 font-mono text-[9px] font-bold tracking-wider ${htfAgree >= 2 ? "border-emerald-400/40 bg-emerald-500/10 text-emerald-300" : "border-amber-400/40 bg-amber-400/10 text-amber-200"}`}>
                          {htfAgree}/3 HTF AGREE WITH {a.lean}
                        </span>
                      ) : undefined
                    }
                    pad={false}
                  >
                    {!mtf.length ? (
                      <p className="flex items-center gap-2 p-5 font-mono text-xs text-zinc-500">
                        <Loader2 size={13} className="animate-spin text-cyan-400" /> Telemetry syncing 6 timeframes…
                      </p>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full min-w-[680px] text-left text-[11.5px]">
                          <thead className="glass font-mono text-[8.5px] uppercase tracking-[.1em] text-zinc-400 border-b border-white/[.06]">
                            <tr>
                              {["CLOCK", "BIAS", "SCORE", "AGREEMENT", "RSI", "ADX", "DELTA FLOW", "STRUCTURE"].map((h) => (
                                <th key={h} className="px-3.5 py-2 font-bold">{h}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {mtf.map((m) => (
                              <tr
                                key={m.timeframe}
                                onClick={() => setTf(m.timeframe)}
                                className={`cursor-pointer border-t border-white/[.04] transition hover:bg-white/[.075] ${
                                  m.timeframe === tf ? "bg-cyan-500/[.07]" : ""
                                }`}
                              >
                                <td className="px-3.5 py-2">
                                  <b className="font-mono font-bold text-zinc-100">{m.timeframe}</b>{" "}
                                  <span className="font-mono text-[9px] text-zinc-400 uppercase">{m.role}</span>
                                </td>
                                <td className="px-3.5 py-2"><BiasBadge bias={m.bias} grade={m.grade} /></td>
                                <td className="w-[160px] px-3.5 py-2">
                                  <div className="flex items-center gap-2">
                                    <ScoreBar score={m.score} />
                                    <span className="w-7 font-mono text-[10.5px] font-bold tabular-nums text-zinc-200">
                                      {signed(m.score, 0)}
                                    </span>
                                  </div>
                                </td>
                                <td className="px-3.5 py-2 font-mono tabular-nums text-zinc-200">{m.confidence}%</td>
                                <td className="px-3.5 py-2 font-mono tabular-nums text-zinc-400">{m.rsi.toFixed(0)}</td>
                                <td className="px-3.5 py-2 font-mono tabular-nums text-zinc-400">{m.adx.toFixed(0)}</td>
                                <td className={`px-3.5 py-2 font-mono tabular-nums ${m.deltaPct >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                                  {signed(m.deltaPct, 0)}%
                                </td>
                                <td className="px-3.5 py-2 text-zinc-400">{m.structure}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                    {htf.length > 0 && (
                      <p className="border-t border-white/[.05] glass px-3.5 py-2 font-mono text-[10.5px] leading-relaxed text-zinc-400">
                        {htfAgree >= 2
                          ? `» Telemetry alignment: ${htfAgree}/3 higher clocks confirm ${a.lean.toLowerCase()}. Trend pullbacks have momentum support.`
                          : `» Divergent HTF bias: 15m/1H/4H do not confirm this scalp. Treat as counter-trend with reduced hold times.`}
                      </p>
                    )}
                  </Panel>
                )}

                {/* levels + book */}
                {(deskTab === "all" || deskTab === "flow") && (
                  <div className="grid gap-3 lg:grid-cols-2">
                    <Panel title="Structural Pivot Levels" sub="Clustered swing pivots · Arm alert with one click">
                      <div className="space-y-1">
                        {[...a.levels.resistances].reverse().map((l, i, arr) => (
                          <div key={`r${l.price}`} className="flex items-center gap-3 rounded-md px-2.5 py-1.5 transition hover:bg-white/[.075]">
                            <span className="w-6 font-mono text-[9.5px] font-bold text-rose-400">R{arr.length - i}</span>
                            <b className="font-mono text-[12.5px] tabular-nums text-zinc-100">{fmtPrice(l.price, symbol)}</b>
                            <span className="flex gap-0.5">
                              {Array.from({ length: Math.min(5, l.touches) }).map((_, j) => (
                                <span key={j} className="h-2.5 w-1 rounded-sm bg-rose-400/80" />
                              ))}
                            </span>
                            <span className="ml-auto font-mono text-[9.5px] tabular-nums text-zinc-400">
                              {l.touches}x · {l.distanceAtr.toFixed(1)} ATR
                            </span>
                            <button
                              aria-label="Alert at resistance"
                              onClick={() => addAlert(l.price, `Resistance R${arr.length - i} on ${tf}`)}
                              className="text-zinc-500 hover:text-cyan-300 transition"
                            >
                              <Bell size={12} />
                            </button>
                          </div>
                        ))}
                        <div className="relative my-2 flex items-center gap-3">
                          <span className="h-px flex-1 bg-cyan-400/30" />
                          <span className="rounded border border-cyan-400/40 bg-cyan-500/10 px-2.5 py-0.5 font-mono text-[9.5px] font-bold tabular-nums text-cyan-300">
                            MARK {fmtPrice(a.price, symbol)}
                          </span>
                          <span className="h-px flex-1 bg-cyan-400/30" />
                        </div>
                        <p className="px-2 pb-1 font-mono text-[9.5px] tabular-nums text-zinc-400">
                          VWAP {fmtPrice(a.ind.vwap, symbol)} · EMA21 {fmtPrice(a.ind.ema21, symbol)} · 96-Bar Range {fmtPrice(a.ind.rangeLow, symbol)} – {fmtPrice(a.ind.rangeHigh, symbol)}
                        </p>
                        {a.levels.supports.map((l, i) => (
                          <div key={`s${l.price}`} className="flex items-center gap-3 rounded-md px-2.5 py-1.5 transition hover:bg-white/[.075]">
                            <span className="w-6 font-mono text-[9.5px] font-bold text-emerald-400">S{i + 1}</span>
                            <b className="font-mono text-[12.5px] tabular-nums text-zinc-100">{fmtPrice(l.price, symbol)}</b>
                            <span className="flex gap-0.5">
                              {Array.from({ length: Math.min(5, l.touches) }).map((_, j) => (
                                <span key={j} className="h-2.5 w-1 rounded-sm bg-emerald-400/80" />
                              ))}
                            </span>
                            <span className="ml-auto font-mono text-[9.5px] tabular-nums text-zinc-400">
                              {l.touches}x · {l.distanceAtr.toFixed(1)} ATR
                            </span>
                            <button
                              aria-label="Alert at support"
                              onClick={() => addAlert(l.price, `Support S${i + 1} on ${tf}`)}
                              className="text-zinc-500 hover:text-cyan-300 transition"
                            >
                              <Bell size={12} />
                            </button>
                          </div>
                        ))}
                      </div>
                    </Panel>

                    <Panel
                      title={a.flowMode === "proxy" ? "Order Flow · Proxy Delta" : "Taker Delta & Order Book"}
                      sub={a.flowMode === "proxy" ? "Close Location Value (CLV) × tick volume · no centralized L2 book" : "Executed flow weights over spoofable depth"}
                      right={
                        <span
                          className={`rounded border px-2 py-0.5 font-mono text-[8.5px] font-bold tracking-[.08em] ${
                            a.flowMode === "proxy" || !book
                              ? "border-amber-400/35 bg-amber-400/10 text-amber-200"
                              : "border-emerald-400/35 bg-emerald-500/10 text-emerald-300"
                          }`}
                        >
                          {a.flowMode === "proxy" || !book ? "PROXY FLOW" : "L2 BOOK · TAKER"}
                        </span>
                      }
                    >
                      <div className="flex items-baseline justify-between font-mono text-[10.5px] tabular-nums">
                        <span className="text-emerald-400 font-bold">
                          {a.flowMode === "proxy" ? "EST. BUY" : "BUYERS"} {(50 + a.ind.deltaPct / 2).toFixed(0)}%
                        </span>
                        <span className="text-zinc-400">12-bar {a.flowMode === "proxy" ? "proxy" : "delta"} {signed(a.ind.deltaPct, 0)}%</span>
                        <span className="text-rose-400 font-bold">
                          {(50 - a.ind.deltaPct / 2).toFixed(0)}% {a.flowMode === "proxy" ? "EST. SELL" : "SELLERS"}
                        </span>
                      </div>
                      <div className="mt-1.5 flex h-2 overflow-hidden rounded-full border border-white/[.06] glass-soft">
                        <div className="bg-emerald-400 transition-all duration-300" style={{ width: `${clamp(50 + a.ind.deltaPct / 2, 3, 97)}%` }} />
                        <div className="flex-1 bg-rose-500" />
                      </div>
                      {a.flowMode === "taker" && book ? (
                        <div className="mt-3.5 grid grid-cols-2 gap-3 font-mono text-[10px] tabular-nums">
                          <div>
                            <p className="mb-1 flex justify-between font-mono text-[8.5px] uppercase tracking-wider text-zinc-400">
                              <span>Bids (Depth)</span>
                              <span className="text-emerald-400">{bidTot + askTot ? ((bidTot / (bidTot + askTot)) * 100).toFixed(0) : 50}%</span>
                            </p>
                            {book.bids.slice(0, 7).map(([p, q], i) => (
                              <div key={i} className="relative flex justify-between px-1.5 py-[2px]">
                                <span className="absolute inset-y-0 right-0 rounded-sm bg-emerald-500/15" style={{ width: `${(q / bookMax) * 100}%` }} />
                                <span className="relative text-emerald-300">{fmtPrice(p, symbol)}</span>
                                <span className="relative text-zinc-400">{fmtQty(q)}</span>
                              </div>
                            ))}
                          </div>
                          <div>
                            <p className="mb-1 flex justify-between font-mono text-[8.5px] uppercase tracking-wider text-zinc-400">
                              <span>Asks (Depth)</span>
                              <span className="text-rose-400">{bidTot + askTot ? ((askTot / (bidTot + askTot)) * 100).toFixed(0) : 50}%</span>
                            </p>
                            {book.asks.slice(0, 7).map(([p, q], i) => (
                              <div key={i} className="relative flex justify-between px-1.5 py-[2px]">
                                <span className="absolute inset-y-0 left-0 rounded-sm bg-rose-500/15" style={{ width: `${(q / bookMax) * 100}%` }} />
                                <span className="relative text-rose-300">{fmtPrice(p, symbol)}</span>
                                <span className="relative text-zinc-400">{fmtQty(q)}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      ) : (
                        <div className="mt-3.5 rounded-lg border border-white/[.06] glass p-3">
                          <div className="mb-2 flex items-center justify-between font-mono text-[8.5px] uppercase tracking-wider text-zinc-400">
                            <span>12-bar CLV delta histogram</span>
                            <span className={a.ind.cvdSlope >= 0 ? "text-emerald-400" : "text-rose-400"}>
                              CVD {a.ind.cvdSlope >= 0 ? "RISING" : "FALLING"}
                            </span>
                          </div>
                          <div className="relative flex h-[92px] items-center gap-1.5">
                            <div className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-white/15" />
                            {a.proxyBars.map((b, idx) => {
                              const pct = Math.max(6, Math.round(Math.abs(b.clv) * 46));
                              const up = b.clv >= 0;
                              return (
                                <div key={idx} className="relative flex h-full flex-1 flex-col items-center justify-center" title={`${new Date(b.t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · CLV ${(b.clv * 100).toFixed(0)}%`}>
                                  <div
                                    className={`absolute w-full max-w-[16px] rounded-sm ${up ? "bottom-1/2 bg-emerald-400/80" : "top-1/2 bg-rose-500/80"}`}
                                    style={{ height: `${pct}%` }}
                                  />
                                </div>
                              );
                            })}
                          </div>
                          <div className="mt-1.5 flex justify-between font-mono text-[8px] text-zinc-500">
                            <span>−12 bars</span>
                            <span>formula: (2C − H − L) / (H − L) × vol</span>
                            <span>latest</span>
                          </div>
                        </div>
                      )}
                      <p className="mt-3 font-mono text-[10px] leading-relaxed text-zinc-400">
                        {a.flowMode === "taker" && book
                          ? `Depth bucketed into 2.5bp bands from 500 levels. Default round-trip friction: ${formatSpreadCost(symbol, a.price)}.`
                          : `No spoofed L2 depth is rendered for ${activeInst.label}. Default round-trip spread/friction: ${formatSpreadCost(symbol, a.price)}.`}
                      </p>
                    </Panel>
                  </div>
                )}

                {/* analyst chat */}
                {(deskTab === "all" || deskTab === "analyst") && (
                  <div id="analyst" className="scroll-mt-20">
                    <Panel
                      title="AI Desk Analyst Terminal"
                      sub={`Real-time answers computed from ${instrument(symbol).label} ${tf} candle telemetry`}
                      right={
                        <span className="flex items-center gap-1.5 rounded border border-cyan-400/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-[8.5px] font-bold tracking-wider text-cyan-200">
                          <Sparkles size={10} /> ENGINE STREAM
                        </span>
                      }
                    >
                      <div ref={chatRef} className="max-h-[300px] space-y-2.5 overflow-y-auto pr-1">
                        {messages.map((m, i) =>
                          m.role === "user" ? (
                            <div key={i} className="flex justify-end">
                              <p className="max-w-[80%] rounded-lg rounded-br-none border border-cyan-500/30 bg-cyan-500/15 px-3 py-2 text-xs font-medium text-cyan-100">
                                {m.text}
                              </p>
                            </div>
                          ) : (
                            <div key={i} className="flex gap-2">
                              <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded border border-cyan-400/40 bg-cyan-500/15 font-display text-[11px] font-bold text-cyan-300">
                                T
                              </span>
                              <p className="max-w-[88%] rounded-lg rounded-tl-none border border-white/[.08] glass px-3 py-2 text-xs leading-relaxed text-zinc-200">
                                {m.text}
                              </p>
                            </div>
                          ),
                        )}
                        {thinking && (
                          <p className="thinking pl-8 font-mono text-xs text-cyan-400">
                            decoding tape metrics<span>.</span><span>.</span><span>.</span>
                          </p>
                        )}
                      </div>
                      <div className="mt-3 flex flex-wrap gap-1">
                        {[
                          "Why this call?",
                          "Where exactly do I enter?",
                          "What if I'm wrong?",
                          "How should I size it?",
                          "Do higher timeframes agree?",
                          "Tempted to chase it now…",
                          "What does order flow say?",
                          "Has this been backtested?",
                        ].map((q) => (
                          <button
                            key={q}
                            onClick={() => ask(q)}
                            className="rounded border border-white/[.08] glass-soft px-2.5 py-1 font-mono text-[10.5px] text-zinc-400 transition hover:border-cyan-400/50 hover:text-cyan-200"
                          >
                            {q}
                          </button>
                        ))}
                      </div>
                      <form onSubmit={(e) => { e.preventDefault(); ask(question); }} className="mt-3 flex gap-2">
                        <input
                          value={question}
                          onChange={(e) => setQuestion(e.target.value)}
                          placeholder={`Ask about ${instrument(symbol).short} — entry, stop, VWAP, sizing, session risk…`}
                          className="min-w-0 flex-1 rounded-lg border border-white/10 glass px-3 py-2 font-mono text-xs text-white outline-none placeholder:text-zinc-600 focus:border-cyan-400/60"
                        />
                        <button className="flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-cyan-400 to-teal-400 px-3.5 py-2 font-mono text-xs font-bold text-slate-950 transition hover:brightness-110">
                          <Send size={13} />
                          <span className="hidden sm:inline">Submit</span>
                        </button>
                      </form>
                    </Panel>
                  </div>
                )}
              </>}
            </div>

            {/* ---------- Right rail ---------- */}
            <aside className="space-y-4">
              {!a ? (
                <div className="h-[420px] animate-pulse rounded-xl border border-white/[.07] glass" />
              ) : (
                <>
                  <TiltCard
                    max={3}
                    lift={8}
                    className={`overflow-hidden rounded-xl border ${
                      a.bias === "LONG"
                        ? "border-emerald-400/40 bg-gradient-to-b from-[#0c1613] to-[#0a0f0d] shadow-[0_0_24px_rgba(46,230,168,0.1)]"
                        : a.bias === "SHORT"
                        ? "border-rose-400/40 bg-gradient-to-b from-[#180e12] to-[#0f090c] shadow-[0_0_24px_rgba(255,80,101,0.1)]"
                        : "border-amber-400/30 bg-gradient-to-b from-[#16130c] to-[#0d0b07] shadow-[0_0_24px_rgba(245,158,11,0.08)]"
                    }`}
                  >
                    <div className="flex items-center justify-between border-b border-white/[.06] glass-soft px-3.5 py-2">
                      <p className="flex items-center gap-1.5 font-mono text-[9px] font-bold uppercase tracking-[.1em] text-cyan-300">
                        <Brain size={12} /> Analyst Verdict · {tf}
                      </p>
                      <span className="flex items-center gap-1 font-mono text-[9px] tabular-nums text-zinc-400">
                        <Activity size={10} className="text-cyan-400" /> live re-read
                      </span>
                    </div>
                    <div className="flex items-end justify-between gap-3 px-4 pt-3">
                      <div>
                        <h2 className={`display-tight font-display text-[40px] font-extrabold leading-[.9] ${biasColor}`}>
                          {a.bias === "LONG" ? "BUY" : a.bias === "SHORT" ? "SELL" : <>NO<br />TRADE</>}
                        </h2>
                        {a.bias !== "NO TRADE" && (
                          <p className="mt-1 font-mono text-[9.5px] font-bold uppercase tracking-[.1em] text-zinc-400">
                            {a.bias} BIAS · {a.playbook.name}
                          </p>
                        )}
                        <p className="mt-1.5 font-mono text-[11px] text-zinc-400">
                          {a.regime} · <span className="text-cyan-300 font-semibold">{a.passed}/7</span> checks
                        </p>
                      </div>
                      <div className="text-right">
                        <p className={`price-hero inline-block rounded-md px-1 font-mono text-[40px] font-bold leading-none tabular-nums text-zinc-50 ${confidencePulse.pulse ? "value-pop" : ""}`}>
                          {a.confidence}
                          <span className="text-lg text-zinc-400">%</span>
                        </p>
                        <p className="mt-1 font-mono text-[8.5px] uppercase tracking-[.08em] text-zinc-400">
                          agreement meter
                        </p>
                        {a.grade !== "—" && (
                          <span
                            style={{ transform: "translateZ(18px)" }}
                            className="mt-1.5 inline-block rounded border border-cyan-400/40 bg-cyan-500/20 px-2 py-0.5 font-mono text-xs font-bold tracking-[.08em] text-cyan-200 shadow-[0_0_8px_rgba(0,240,255,0.2)]"
                          >
                            GRADE {a.grade}
                          </span>
                        )}
                        {a.grade !== "—" && (() => {
                          const row = cal?.outOfSample.find((g) => g.grade === a.grade);
                          if (!row || row.filled < 1 || row.hitRatePct === null || row.avgR === null) return null;
                          const thin = row.filled < 30;
                          return (
                            <p className={`mt-1 font-mono text-[8.5px] uppercase tracking-[.06em] ${thin ? "text-amber-300/80" : row.avgR > 0 ? "text-emerald-300/90" : "text-rose-300/90"}`}>
                              tested {row.hitRatePct}% hit · {row.avgR > 0 ? "+" : ""}{row.avgR}R · n={row.filled}{thin ? " (thin)" : ""}
                            </p>
                          );
                        })()}
                      </div>
                    </div>
                    <div className="px-4 pt-3">
                      <div className="relative h-2 rounded-full border border-white/[.08] glass-soft overflow-hidden">
                        <div className="absolute inset-0 bg-gradient-to-r from-rose-500 via-amber-400 to-emerald-400 opacity-80" />
                        <span
                          className="absolute top-0 bottom-0 w-1 bg-white shadow-[0_0_8px_rgba(255,255,255,1)] transition-all duration-300"
                          style={{ left: `${(a.score + 100) / 2}%` }}
                        />
                      </div>
                      <div className="mt-1 flex justify-between font-mono text-[8.5px] tabular-nums text-zinc-400">
                        <span>−100 SELL</span>
                        <span className="font-bold text-zinc-200">{signed(a.score, 0)}</span>
                        <span>BUY +100</span>
                      </div>
                    </div>
                    <div className="mx-4 mb-3 rounded-xl border border-white/[.06] glass p-2.5">
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <span className="micro-label text-cyan-400/80">Engine Core · 7-node confluence</span>
                        <span className="font-mono text-[8.5px] tabular-nums text-zinc-500">
                          {a.flowMode === "proxy" ? "CLV proxy flow" : "L2 taker flow"}
                        </span>
                      </div>
                      <EngineCore
                        engines={a.components.map((c) => ({ key: c.key, name: c.name, score: c.score, weight: c.weight }))}
                        bias={a.bias}
                        score={a.score}
                        atrPct={a.ind.atrPct}
                        height={176}
                      />
                    </div>
                    <p className="verdict-text px-4 pb-3.5 pt-1 text-[12.5px] text-zinc-300 font-sans">
                      {a.thesis}
                    </p>
                    <div className="flex gap-2 border-t border-white/[.06] glass-soft px-3.5 py-2.5">
                      <button
                        onClick={() => void pinRead()}
                        className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-white/10 glass-soft py-1.5 font-mono text-[11px] font-semibold text-zinc-200 transition hover:border-cyan-400/50 hover:text-cyan-200"
                      >
                        <Pin size={11} /> Pin Read
                      </button>
                      <button
                        onClick={() => setView("lab")}
                        className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-white/10 glass-soft py-1.5 font-mono text-[11px] font-semibold text-zinc-200 transition hover:border-cyan-400/50 hover:text-cyan-200"
                      >
                        <FlaskConical size={11} /> Backtest
                      </button>
                    </div>
                  </TiltCard>

                  {/* plan */}
                  <Panel
                    tilt={3}
                    title={a.bias === "NO TRADE" ? `Conditional ${a.lean.toLowerCase()} plan` : "The Trade Plan"}
                    sub={a.bias === "NO TRADE" ? "Conditional limit · confirmed close required" : "Pullback limit at confluence"}
                    right={
                      <button
                        aria-label="Copy plan"
                        onClick={() => {
                          navigator.clipboard?.writeText(buildPlanCopyText(a));
                          notify("Plan copied — paste it into your notes before you touch the order ticket.");
                        }}
                        className="grid h-7 w-7 place-items-center rounded border border-white/10 text-zinc-400 transition hover:border-cyan-400/50 hover:text-cyan-300"
                      >
                        <Copy size={12} />
                      </button>
                    }
                  >
                    <div className="flex items-start gap-2.5">
                      <span className="grid h-7 w-7 shrink-0 place-items-center rounded border border-cyan-400/30 bg-cyan-500/10 text-cyan-300">
                        <Crosshair size={14} />
                      </span>
                      <div>
                        <h3 className="font-display text-[15px] font-bold leading-tight text-zinc-50">
                          {a.playbook.name}
                        </h3>
                        <p className="mt-0.5 text-[11.5px] leading-relaxed text-zinc-400">
                          {a.playbook.desc}
                        </p>
                      </div>
                    </div>
                    <div className="mt-3 space-y-1 font-mono tabular-nums text-xs">
                      {[
                        { l: "TP3 · runner", p: a.plan.tp3, r: "+2.9R", c: "text-emerald-400", dot: "bg-emerald-400/60" },
                        { l: "TP2 · main target", p: a.plan.tp2, r: `+${a.plan.rr2.toFixed(1)}R`, c: "text-emerald-400 font-bold", dot: "bg-emerald-400" },
                        { l: "TP1 · bank half", p: a.plan.tp1, r: "+1.0R", c: "text-emerald-400", dot: "bg-emerald-400" },
                        { l: `Entry zone (${a.plan.distanceAtr.toFixed(1)} ATR)`, p: a.plan.entry, r: `${fmtPrice(a.plan.entryLow, symbol)}–${fmtPrice(a.plan.entryHigh, symbol)}`, c: "text-cyan-300 font-bold", dot: "bg-cyan-400 shadow-[0_0_8px_rgba(0,240,255,0.8)]" },
                        { l: "Stop · invalidation", p: a.plan.stop, r: `−1R · ${a.plan.riskPct.toFixed(2)}%`, c: "text-rose-400 font-bold", dot: "bg-rose-500" },
                      ].sort((x, y) => y.p - x.p).map((row) => (
                        <div
                          key={row.l}
                          className={`flex items-center gap-2 rounded-md px-2.5 py-1.5 transition ${
                            row.l.startsWith("Entry")
                              ? "border border-cyan-400/40 bg-cyan-500/10 shadow-[0_0_12px_rgba(0,240,255,0.08)]"
                              : "border border-white/[.04] glass"
                          }`}
                        >
                          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${row.dot}`} />
                          <span className="min-w-0 flex-1 truncate text-[11px] font-sans text-zinc-400">{row.l}</span>
                          <span className="text-right">
                            <b className={`block font-mono text-[12.5px] tabular-nums ${row.c}`}>{fmtPrice(row.p, symbol)}</b>
                            <span className="font-mono text-[8.5px] text-zinc-500">{row.r}</span>
                          </span>
                        </div>
                      ))}
                    </div>
                    {a.plan.isChase && (
                      <p className="mt-2.5 flex gap-2 rounded-md border border-amber-400/30 bg-amber-400/10 px-2.5 py-2 text-xs leading-relaxed text-amber-200">
                        <Zap size={13} className="mt-0.5 shrink-0 text-amber-400" />
                        Price has already run {a.plan.distanceAtr.toFixed(1)} ATR from the zone. Chasing ruins reward-to-risk.
                      </p>
                    )}
                    <div className="mt-3 space-y-1.5 text-xs leading-relaxed border-t border-white/[.06] pt-2.5 font-sans">
                      <p className="text-zinc-300">
                        <span className="font-mono text-[8.5px] font-bold uppercase tracking-[.1em] text-cyan-300">TRIGGER: </span>
                        {a.plan.trigger}
                      </p>
                      <p className="text-zinc-300">
                        <span className="font-mono text-[8.5px] font-bold uppercase tracking-[.1em] text-rose-400">INVALIDATION: </span>
                        {a.plan.invalidation}
                      </p>
                    </div>
                    <div className="mt-3 border-t border-white/[.06] pt-2.5">
                      <p className="mb-1.5 flex items-center justify-between font-mono text-[9px] font-bold uppercase tracking-[.1em] text-zinc-400">
                        <span>Pre-Trade Checklist</span>
                        <span className={a.passed >= 5 ? "text-emerald-400" : "text-amber-400"}>{a.passed}/7</span>
                      </p>
                      <ul className="space-y-1">
                        {a.checklist.map((c) => (
                          <li key={c.label} className="flex items-start gap-2 text-[11.5px]">
                            <span className={`mt-0.5 grid h-3.5 w-3.5 shrink-0 place-items-center rounded ${c.pass ? "bg-emerald-500/20 text-emerald-300" : "bg-rose-500/20 text-rose-300"}`}>
                              {c.pass ? <Check size={9} /> : <X size={9} />}
                            </span>
                            <span className={c.pass ? "text-zinc-300" : "text-zinc-500"}>
                              {c.label} <span className="font-mono text-[9px] text-zinc-500">· {c.detail}</span>
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </Panel>

                  {/* risk */}
                  {sizing && (
                    <Panel tilt={3} title="Risk First, Size Second" sub="Stop distance dictates position size — not hope">
                      <div className="grid grid-cols-2 gap-1 rounded-lg border border-white/[.06] glass p-0.5">
                        {(["LIMIT", "MARKET"] as const).map((m) => (
                          <button
                            key={m}
                            onClick={() => setEntryMode(m)}
                            className={`rounded py-1.5 font-mono text-[10px] font-bold tracking-wider transition ${
                              entryMode === m
                                ? "bg-cyan-500/20 text-cyan-200 border border-cyan-400/30 shadow-[0_0_8px_rgba(0,240,255,0.15)]"
                                : "text-zinc-400 hover:text-zinc-200"
                            }`}
                          >
                            {m === "LIMIT" ? "LIMIT · PLAN" : "MARKET · NOW"}
                          </button>
                        ))}
                      </div>
                      {entryMode === "MARKET" && (
                        <p className="mt-1.5 font-mono text-[10.5px] leading-relaxed text-amber-300/90">
                          Market mode re-anchors the ATR stop to current price. You give up the pullback level.
                        </p>
                      )}
                      <div className="mt-3 grid grid-cols-2 gap-2">
                        <div>
                          <label className={labelCls}>Account $</label>
                          <input
                            type="number"
                            value={account}
                            onChange={(e) => setAccount(clamp(+e.target.value || 0, 0, 10000000))}
                            className={inputCls}
                          />
                        </div>
                        <div>
                          <label className={labelCls}>Risk Budget</label>
                          <div className="flex h-[34px] items-center rounded-lg border border-white/[.12] glass px-3 font-mono text-xs font-bold tabular-nums text-cyan-300">
                            {fmtUsd(sizing.risk)}{" "}
                            <span className="ml-1 font-normal text-zinc-500">({riskPct}%)</span>
                          </div>
                        </div>
                      </div>
                      <input
                        type="range"
                        className="mt-2.5 w-full"
                        min={0.25}
                        max={3}
                        step={0.25}
                        value={riskPct}
                        onChange={(e) => setRiskPct(+e.target.value)}
                      />
                      <div className="mt-0.5 flex justify-between font-mono text-[8px] text-zinc-500">
                        <span>0.25% TENTATIVE</span>
                        <span>1% STANDARD</span>
                        <span>3% RECKLESS</span>
                      </div>
                      <div className="mt-2.5 grid grid-cols-3 gap-1.5 font-mono text-center">
                        {[
                          ["POSITION", `${fmtQty(sizing.qty)} ${instrument(symbol).short}`],
                          ["NOTIONAL", fmtUsd(sizing.notional)],
                          ["LEVERAGE", `${sizing.leverage.toFixed(1)}×`],
                          ["ENTRY", fmtPrice(sizing.entry, symbol)],
                          ["IF TP2 HITS", `+${fmtUsd(sizing.reward)}`],
                          [activeInst.hasOrderBook ? "EST. FEES" : "EST. SPREAD", fmtUsd(sizing.fees)],
                        ].map(([k, v]) => (
                          <div key={k} className="rounded-md border border-white/[.04] glass px-2 py-1.5" title={k.startsWith("EST.") ? sizing.spreadLabel : undefined}>
                            <p className="text-[7.5px] uppercase tracking-wider text-zinc-500">{k}</p>
                            <p className={`mt-0.5 truncate text-[11px] font-bold tabular-nums ${k === "LEVERAGE" && sizing.leverage > 5 ? "text-rose-400" : k === "IF TP2 HITS" ? "text-emerald-400" : "text-zinc-200"}`}>
                              {v}
                            </p>
                          </div>
                        ))}
                      </div>
                      <p className="mt-2 flex gap-1.5 text-[11px] leading-relaxed text-zinc-400">
                        <ShieldAlert size={12} className="mt-0.5 shrink-0 text-cyan-400" />
                      {sizing.leverage > 5
                        ? `Leverage is ${sizing.leverage.toFixed(1)}x — cut risk percent rather than tightening stop into noise. Spread: ${sizing.spreadLabel}.`
                        : `At ${riskPct}%, a 3% daily cap gives ${Math.max(1, Math.floor(3 / riskPct))} stop-outs before stand-down. Spread: ${sizing.spreadLabel}.`}
                      </p>
                      <button
                        disabled={saving}
                        onClick={() => void saveTrade()}
                        className={`mt-3 flex w-full items-center justify-center gap-2 rounded-lg py-2.5 font-mono text-xs font-bold text-slate-950 transition hover:brightness-110 disabled:opacity-50 ${
                          a.bias === "NO TRADE"
                            ? "bg-amber-300"
                            : a.lean === "LONG"
                            ? "bg-gradient-to-r from-emerald-400 to-teal-300 shadow-[0_0_16px_rgba(46,230,168,0.25)]"
                            : "bg-gradient-to-r from-rose-400 to-red-500 shadow-[0_0_16px_rgba(255,80,101,0.25)]"
                        }`}
                      >
                        {saving ? <Loader2 size={14} className="animate-spin" /> : <Target size={14} />}
                        {entryMode === "LIMIT" ? `Save ${a.lean.toLowerCase()} plan to journal` : `Open paper ${a.lean.toLowerCase()} at market`}
                      </button>
                      <button
                        onClick={() => addAlert(a.plan.entry, `Entry zone for the ${tf} ${a.lean.toLowerCase()} plan`)}
                        className="mt-1.5 flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/10 glass py-2 font-mono text-[11px] font-semibold text-zinc-200 transition hover:border-cyan-400/50 hover:text-cyan-200"
                      >
                        <Bell size={12} /> Alert me at entry zone ({fmtPrice(a.plan.entry, symbol)})
                      </button>
                      <p className="mt-1.5 text-center font-mono text-[8px] uppercase tracking-[.1em] text-zinc-600">
                        Paper trading desk · zero real funds placed
                      </p>
                    </Panel>
                  )}

                  <Panel tilt={3} title="Threats & Invalidation Rules">
                    <ul className="space-y-2">
                      {a.warnings.map((w, i) => (
                        <li key={i} className="flex gap-2 text-xs leading-relaxed text-zinc-300">
                          <TriangleAlert size={12} className="mt-0.5 shrink-0 text-amber-400" />
                          <span>{w}</span>
                        </li>
                      ))}
                    </ul>
                    <p className="mb-1.5 mt-3 font-mono text-[9px] font-bold uppercase tracking-[.1em] text-cyan-400/90">
                      What flips the bias
                    </p>
                    <ul className="space-y-1.5">
                      {a.whatChanges.map((w, i) => (
                        <li key={i} className="flex gap-2 text-xs leading-relaxed text-zinc-400">
                          <Gauge size={12} className="mt-0.5 shrink-0 text-zinc-500" />
                          <span>{w}</span>
                        </li>
                      ))}
                    </ul>
                  </Panel>
                </>
              )}
            </aside>
          </div>
        </main>
      )}

      {/* ---------- Footer ---------- */}
      <footer className="border-t border-white/[.06] glass backdrop-blur">
        <div className="mx-auto grid max-w-[1720px] gap-8 px-7 pb-28 pt-10 md:grid-cols-[1.2fr_1fr_1fr] text-xs">
          <div>
            <p className="flex items-center gap-2 font-display text-base font-bold text-zinc-50">
              <span className="grid h-7 w-7 place-items-center rounded border border-cyan-400/40 bg-cyan-500/10 text-cyan-300">
                T
              </span>{" "}
              TALON Telemetry Engine
            </p>
            <p className="mt-2.5 max-w-md text-xs leading-relaxed text-zinc-400">
              Minimalist cyber HUD designed for scalpers and quantitative analysts. Built around explainable confluence and risk preservation — no trades are forced.
            </p>
          </div>
          <div className="text-zinc-400 leading-relaxed font-mono text-[11px]">
            <p className="mb-1.5 flex items-center gap-1.5 font-bold uppercase tracking-[.1em] text-cyan-400">
              <Landmark size={12} /> Scoring Algorithm
            </p>
            Trend 22% · Momentum 18% · Structure 16% · Order Flow 14% · VWAP 12% · Trigger 10% · Volatility 8%. Agreement threshold is 57% with strict checklist confirmation.
          </div>
          <div className="text-zinc-400 leading-relaxed font-mono text-[11px]">
            <p className="mb-1.5 font-bold uppercase tracking-[.1em] text-zinc-300">
              Feed & Execution Disclaimers
            </p>
            {source === "BINANCE"
              ? "Live Binance spot stream active with L2 order book depth."
              : source === "DERIV"
              ? "Live Deriv Options public WebSocket active using CLV proxy order flow (no centralized L2 book)."
              : source === "YAHOO"
              ? "Yahoo Finance real market data for WTI crude (~10 min delayed commodity feed)."
              : isLiveFeed(source)
              ? "Live market stream active."
              : "All live venues unreachable — deterministic simulation fallback active."}{" "}
            Crypto + XAU/USD stream from Binance, 20 Deriv markets from the Deriv Options public WebSocket, and WTI crude from Yahoo Finance. Simulated paper execution only. Always manage risk.
          </div>
        </div>
      </footer>
      </div>

      <VoiceAssistant
        symbol={symbol}
        timeframe={tf}
        analysis={a}
        account={account}
        riskPct={riskPct}
        alertEvent={voiceAlertEvent}
        onExecuteAction={handleVoiceAction}
      />

      {toast && (
        <div className="rise fixed bottom-5 left-1/2 z-[60] flex w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 items-start gap-3 rounded-xl border border-cyan-400/35 glass px-4 py-3.5 shadow-2xl backdrop-blur">
          <Check size={17} className="mt-0.5 shrink-0 text-cyan-300" />
          <p className="flex-1 text-[13px] leading-relaxed text-zinc-100">{toast}</p>
          <button aria-label="Dismiss" onClick={() => setToast("")} className="text-zinc-500 hover:text-white"><X size={15} /></button>
        </div>
      )}
    </div>
  );
}
