"use client";

import { memo, useCallback, useDeferredValue, useEffect, useMemo, useState } from "react";
import BehaviorInsights from "@/components/BehaviorInsights";
import { Analysis, Candle, INSTRUMENTS, MARKET_CATEGORIES, MarketCategory, TIMEFRAMES, categoryLabel, clamp, feedBadgeLabel, fmtPct, fmtPrice, fmtUsd, formatSpreadCost, instrument, isLiveFeed, runBacktest } from "@/lib/engine";
import { BiasBadge, Empty, Panel, PriceAlert, SavedRead, ScoreBar, Spark, Ticker, TiltCard, Trade, fmtQty, inputCls, labelCls, signed } from "./shared";
import { ArrowRight, Bell, BookOpen, FlaskConical, Loader2, Play, Plus, Radar, RefreshCw, Trash2, TriangleAlert } from "lucide-react";

type ScanRow = Omit<Analysis, "series"> & {
  source: string;
  provider?: string;
  category?: MarketCategory;
  hasOrderBook?: boolean;
  label: string;
  short: string;
  name: string;
  change: number;
  spark: number[];
};

const SCAN_CAT_TABS: { id: MarketCategory | "all"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "crypto", label: "Crypto" },
  { id: "deriv", label: "Deriv" },
  { id: "forex", label: "Forex" },
  { id: "indices", label: "Indices & Metals" },
];

function SourceChip({ source }: { source: string }) {
  const cls =
    source === "BINANCE" || source === "LIVE"
      ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-300"
      : source === "DERIV"
      ? "border-cyan-400/35 bg-cyan-500/10 text-cyan-200"
      : source === "YAHOO"
      ? "border-violet-400/35 bg-violet-500/10 text-violet-200"
      : "border-amber-400/25 bg-amber-400/[.07] text-amber-200/90";
  return (
    <span className={`rounded border px-1.5 py-0.2 font-mono text-[8px] font-bold tracking-wider ${cls}`}>
      {feedBadgeLabel(source)}
    </span>
  );
}

function GroupedInstrumentOptions() {
  return (
    <>
      {MARKET_CATEGORIES.map((cat) => (
        <optgroup key={cat.id} label={cat.label}>
          {INSTRUMENTS.filter((i) => i.category === cat.id).map((i) => (
            <option key={i.symbol} value={i.symbol}>
              {i.label} — {i.name} ({i.costBps} bps)
            </option>
          ))}
        </optgroup>
      ))}
    </>
  );
}

/* ============================== SCANNER ============================== */
// Memoized row: filter/sort keystrokes re-render the list without re-rendering
// every unchanged row (each row carries sparkline SVGs + score bars).
const ScanRowCard = memo(function ScanRowCard({
  r,
  rank,
  tf,
  onOpen,
}: {
  r: ScanRow;
  rank: number;
  tf: string;
  onOpen: (symbol: string, tf: string) => void;
}) {
  return (
    <article
      className={`group relative grid gap-3.5 rounded-xl border p-3.5 transition sm:grid-cols-2 xl:grid-cols-[30px_1.2fr_1fr_1.1fr_1fr_auto] xl:items-center ${
        rank === 0 && r.bias !== "NO TRADE"
          ? "border-cyan-400/40 bg-cyan-500/[.03] shadow-[0_0_20px_rgba(0,240,255,0.06)]"
          : "border-white/[.07] glass hover:border-white/15"
      }`}
    >
      <span className="font-mono text-xs font-bold text-zinc-600">{String(rank + 1).padStart(2, "0")}</span>
      <div className="flex items-center gap-3">
        <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-cyan-400/30 bg-cyan-500/10 font-display text-[11px] font-bold text-cyan-300">
          {r.short.slice(0, 4)}
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <h3 className="font-display font-bold text-zinc-100">{r.label}</h3>
            <BiasBadge bias={r.bias} grade={r.grade} />
            <SourceChip source={r.source} />
          </div>
          <p className="truncate font-mono text-[10px] text-zinc-400">{r.name} · {r.regime} · {r.passed}/7 checks</p>
          <p className="mt-0.5 font-mono text-xs tabular-nums text-zinc-300">
            {fmtPrice(r.price, r.symbol)}{" "}
            <span className={`font-semibold ${r.change >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
              {fmtPct(r.change)}
            </span>
          </p>
        </div>
        <Spark data={r.spark} w={72} h={26} />
      </div>
      <div>
        <div className="flex items-baseline gap-2 font-mono tabular-nums">
          <span className={`font-display text-2xl font-bold ${r.bias === "NO TRADE" ? "text-zinc-400" : r.bias === "LONG" ? "text-emerald-400" : "text-rose-400"}`}>
            {r.confidence}%
          </span>
          <span className="text-[9.5px] uppercase tracking-wider text-zinc-400">
            score {signed(r.score, 0)}
          </span>
        </div>
        <div className="mt-1.5"><ScoreBar score={r.score} /></div>
        <p className="mt-1 flex justify-between font-mono text-[8px] text-zinc-400"><span>−100 SHORT</span><span>LONG +100</span></p>
      </div>
      <div className="grid grid-cols-4 gap-1.5 font-mono text-center md:text-left tabular-nums">
        {[["RSI", r.ind.rsi.toFixed(0)], ["ADX", r.ind.adx.toFixed(0)], [r.flowMode === "proxy" ? "PROXY" : "FLOW", `${signed(r.ind.deltaPct, 0)}%`], ["VWAP", `${signed(r.ind.vwapDist, 1)}A`]].map(([k, v]) => (
          <div key={k} className="rounded border border-white/[.04] glass px-2 py-1">
            <p className="text-[7.5px] uppercase tracking-wider text-zinc-400">{k}</p>
            <p className="mt-0.5 text-[11px] font-bold text-zinc-200">{v}</p>
          </div>
        ))}
        <p className="col-span-4 truncate text-left font-sans text-[10.5px] text-zinc-400 mt-0.5">{r.structure.label}</p>
      </div>
      <div className="font-mono text-[10.5px] tabular-nums leading-relaxed text-zinc-400">
        <p><span className="text-zinc-400 font-bold uppercase text-[9px]">PLAY</span> <span className="text-zinc-200">{r.playbook.name}</span></p>
        <p><span className="text-zinc-400 font-bold uppercase text-[9px]">ZONE</span> {fmtPrice(r.plan.entryLow, r.symbol)}–{fmtPrice(r.plan.entryHigh, r.symbol)}</p>
        <p><span className="text-zinc-400 font-bold uppercase text-[9px]">STOP/TP2</span> <span className="text-rose-400">{fmtPrice(r.plan.stop, r.symbol)}</span> / <span className="text-emerald-400">{fmtPrice(r.plan.tp2, r.symbol)}</span> ({r.plan.rr2.toFixed(1)}R)</p>
      </div>
      <button
        onClick={() => onOpen(r.symbol, tf)}
        className="flex items-center justify-center gap-1.5 rounded-lg border border-cyan-400/30 bg-cyan-500/10 px-3 py-2 font-mono text-xs font-bold text-cyan-200 transition hover:bg-cyan-500/20 active:scale-95"
      >
        Desk <ArrowRight size={13} />
      </button>
    </article>
  );
});

export function Scanner({
  onOpen,
  initialCategory = "all",
}: {
  onOpen: (symbol: string, tf: string) => void;
  initialCategory?: MarketCategory | "all";
}) {
  const [tf, setTf] = useState("5m");
  const [cat, setCat] = useState<MarketCategory | "all">(initialCategory);
  const [rows, setRows] = useState<ScanRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("ALL");
  const [sort, setSort] = useState("confidence");
  const [minConf, setMinConf] = useState(0);
  const [meta, setMeta] = useState<{ source: string; at: number } | null>(null);

  useEffect(() => {
    setCat(initialCategory);
  }, [initialCategory]);

  const scan = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch(`/api/market?mode=scan&interval=${tf}&category=${cat}`);
      const d = await r.json();
      setRows(d.rows ?? []);
      setMeta({ source: d.source ?? "SIM", at: d.scannedAt ?? Date.now() });
    } finally {
      setLoading(false);
    }
  }, [tf, cat]);
  useEffect(() => { scan(); }, [scan]);

  const shown = useMemo(() => {
    const f = rows.filter((r) => r.confidence >= minConf && (filter === "ALL" || (filter === "TRADEABLE" ? r.bias !== "NO TRADE" : r.bias === filter)));
    return [...f].sort((a, b) =>
      sort === "confidence" ? b.confidence - a.confidence :
      sort === "score" ? Math.abs(b.score) - Math.abs(a.score) :
      sort === "move" ? Math.abs(b.change) - Math.abs(a.change) :
      b.ind.atrPct - a.ind.atrPct);
  }, [rows, filter, sort, minConf]);

  const tradeable = rows.filter((r) => r.bias !== "NO TRADE");
  const longs = rows.filter((r) => r.bias === "LONG").length, shorts = rows.filter((r) => r.bias === "SHORT").length;

  return (
    <div className="view-3d scene-3d mx-auto max-w-[1500px] px-3 pb-20 pt-8 sm:px-5">
      <div className="flex flex-wrap items-end justify-between gap-5 border-b border-white/[.06] pb-5">
        <div className="max-w-2xl">
          <p className="font-mono text-[9px] font-bold uppercase tracking-[.1em] text-cyan-400">
            01 · Setup scanner {meta ? `· ${meta.source} · ${new Date(meta.at).toLocaleTimeString()}` : ""}
          </p>
          <h1 className="mt-1.5 display-tight font-display text-[30px] font-extrabold leading-[.95] text-zinc-50 sm:text-[34px]">
            Asset Radar Telemetry
          </h1>
          <p className="mt-2 max-w-xl text-xs leading-relaxed text-zinc-400">
            Cross-asset scanning across {cat === "all" ? `all ${INSTRUMENTS.length} markets` : `${categoryLabel(cat)}`} (Crypto, Deriv Synthetics, Forex, Indices &amp; Metals). Markets without confluence are explicitly marked NO TRADE.
          </p>
        </div>
        <div className="flex gap-5 font-mono tabular-nums">
          {[["Tradeable", `${tradeable.length}/${rows.length || (cat === "all" ? INSTRUMENTS.length : INSTRUMENTS.filter((i) => i.category === cat).length)}`], ["Long / Short", `${longs} / ${shorts}`], ["Standing Aside", String(rows.length - tradeable.length)]].map(([k, v]) => (
            <div key={k} className="rounded-lg border border-white/[.06] glass px-3.5 py-2">
              <p className="text-xl font-bold text-zinc-100">{v}</p>
              <p className="mt-0.5 text-[8.5px] uppercase tracking-[.1em] text-zinc-500">{k}</p>
            </div>
          ))}
        </div>
      </div>

      <div className="mt-5">
        <div className="flex h-1.5 overflow-hidden rounded-full border border-white/[.06] glass-soft" title="Market breadth">
          <div className="bg-emerald-400 transition-all duration-300" style={{ width: `${rows.length ? (longs / rows.length) * 100 : 0}%` }} />
          <div className="bg-slate-700 transition-all duration-300" style={{ width: `${rows.length ? ((rows.length - longs - shorts) / rows.length) * 100 : 100}%` }} />
          <div className="bg-rose-500 transition-all duration-300" style={{ width: `${rows.length ? (shorts / rows.length) * 100 : 0}%` }} />
        </div>
        <p className="mt-1.5 font-mono text-[9.5px] text-zinc-400 tabular-nums">
          Breadth Telemetry: <span className="text-emerald-400 font-bold">{longs}</span> long setups · <span className="text-zinc-400">{rows.length - longs - shorts}</span> no-trade · <span className="text-rose-400 font-bold">{shorts}</span> short
        </p>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-1.5">
        {SCAN_CAT_TABS.map((t) => {
          const count = t.id === "all" ? INSTRUMENTS.length : INSTRUMENTS.filter((i) => i.category === t.id).length;
          return (
            <button
              key={t.id}
              onClick={() => setCat(t.id)}
              className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-mono text-[11px] font-bold transition ${
                cat === t.id
                  ? "border-cyan-400/50 bg-cyan-500/15 text-cyan-200 shadow-[0_0_10px_rgba(0,240,255,0.16)]"
                  : "border-white/[.08] glass text-zinc-400 hover:border-white/20 hover:text-zinc-200"
              }`}
            >
              <span>{t.label}</span>
              <span className="text-[9px] tabular-nums opacity-65">{count}</span>
            </button>
          );
        })}
      </div>

      <div className="sticky top-[54px] z-20 mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-white/[.08] glass p-2 backdrop-blur-md shadow-lg">
        <div className="flex rounded-md border border-white/[.06] glass p-0.5">
          {TIMEFRAMES.slice(0, 5).map((t) => (
            <button
              key={t.id}
              onClick={() => setTf(t.id)}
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
        <div className="flex flex-wrap gap-1">
          {[["ALL", "All"], ["TRADEABLE", "Tradeable only"], ["LONG", "Long"], ["SHORT", "Short"], ["NO TRADE", "No trade"]].map(([id, l]) => (
            <button
              key={id}
              onClick={() => setFilter(id)}
              className={`rounded-md border px-2.5 py-1 font-mono text-[11px] font-semibold transition ${
                filter === id
                  ? "border-cyan-400/50 bg-cyan-500/15 text-cyan-200 shadow-[0_0_8px_rgba(0,240,255,0.15)]"
                  : "border-white/[.08] text-zinc-400 hover:text-white hover:border-white/20"
              }`}
            >
              {l}
            </button>
          ))}
        </div>
        <label className="ml-auto flex items-center gap-2 font-mono text-[9.5px] uppercase tracking-wider text-zinc-400 tabular-nums">
          Min conf <span className="text-cyan-300 font-bold">{minConf}%</span>
          <input type="range" min={0} max={80} step={5} value={minConf} onChange={(e) => setMinConf(+e.target.value)} className="w-20" />
        </label>
        <select
          value={sort}
          onChange={(e) => setSort(e.target.value)}
          className="rounded-md border border-white/[.1] glass px-2.5 py-1.5 font-mono text-xs text-zinc-200 outline-none focus:border-cyan-400/50"
        >
          <option value="confidence">Sort · Confidence</option>
          <option value="score">Sort · Confluence Score</option>
          <option value="move">Sort · 24h Move</option>
          <option value="vol">Sort · Volatility (ATR)</option>
        </select>
        <button
          onClick={scan}
          disabled={loading}
          className="flex items-center gap-1.5 rounded-md bg-gradient-to-r from-cyan-400 to-teal-400 px-3 py-1.5 font-mono text-xs font-bold text-slate-950 shadow-[0_0_12px_rgba(0,240,255,0.25)] transition hover:brightness-110 disabled:opacity-50"
        >
          {loading ? <Loader2 size={13} className="animate-spin" /> : <Radar size={13} />} Rescan
        </button>
      </div>

      {rows.length > 0 && tradeable.length <= 2 && !loading && (
        <p className="mt-3.5 rounded-xl border border-amber-400/25 bg-amber-400/[.06] px-3.5 py-2.5 font-mono text-xs leading-relaxed text-amber-200">
          <b>Low Confluence Board:</b> Only {tradeable.length} of {rows.length} markets clear the threshold on {tf}. Stand aside or set alerts rather than forcing a low-edge scalp.
        </p>
      )}
      <div className="cv-list mt-3.5 space-y-2">
        {loading && !rows.length && Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="h-[96px] animate-pulse rounded-xl border border-white/[.06] glass" />
        ))}
        {!loading && !shown.length && (
          <Panel>
            <Empty icon={<Radar size={18} />} title="No Setups Pass Current Filters" body="Loosen the minimum confidence floor or switch to higher clocks (15m/1H) where structure develops cleaner." />
          </Panel>
        )}
        {shown.map((r, i) => (
          <ScanRowCard key={r.symbol} r={r} rank={i} tf={tf} onOpen={onOpen} />
        ))}
      </div>
      <p className="mt-5 flex gap-2 text-xs leading-relaxed text-zinc-500"><TriangleAlert size={15} className="mt-0.5 shrink-0 text-amber-300" />Confidence measures how strongly the evidence agrees — it is <b className="text-zinc-300">not</b> a probability of profit, and no honest engine can give you one. Always check the higher timeframe on the desk before risking anything.</p>
    </div>
  );
}

/* ============================== BACKTEST LAB ============================== */
const STRATEGIES = [
  { id: "ema" as const, name: "EMA trend cross", desc: "9 crossing the 21 with RSI permission and the 50 EMA as a trend filter. The classic momentum scalp." },
  { id: "vwap" as const, name: "VWAP reclaim", desc: "Close back through session VWAP on real participation. Trades who owns the session." },
  { id: "fade" as const, name: "RSI mean-reversion", desc: "Fade exhaustion at the Bollinger edge when RSI turns back. Range days only, in spirit." },
];

export function Lab({ symbol, setSymbol, tf, setTf }: { symbol: string; setSymbol: (s: string) => void; tf: string; setTf: (s: string) => void }) {
  const [candles, setCandles] = useState<Candle[]>([]);
  const [source, setSource] = useState("");
  const [loading, setLoading] = useState(true);
  const [strategy, setStrategy] = useState<"ema" | "vwap" | "fade">("ema");
  const [stopAtr, setStopAtr] = useState(1);
  const [targetR, setTargetR] = useState(1.8);
  const [costBps, setCostBps] = useState(() => instrument(symbol).costBps);
  const [direction, setDirection] = useState<"both" | "long" | "short">("both");
  const inst = instrument(symbol);

  useEffect(() => {
    setCostBps(instrument(symbol).costBps);
  }, [symbol]);

  useEffect(() => {
    setLoading(true);
    fetch(`/api/market?symbol=${symbol}&interval=${tf}&limit=1000`).then((r) => r.json())
      .then((d) => { setCandles(d.candles ?? []); setSource(d.source ?? "SIM"); })
      .finally(() => setLoading(false));
  }, [symbol, tf]);

  // Deferred slider values: dragging stop/target/cost re-renders the sliders at
  // 60fps while the 4× 1000-candle backtests recompute when the main thread idles.
  const dStopAtr = useDeferredValue(stopAtr);
  const dTargetR = useDeferredValue(targetR);
  const dCostBps = useDeferredValue(costBps);
  const bt = useMemo(() => candles.length > 80 ? runBacktest(candles, strategy, dStopAtr, dTargetR, direction, 36, symbol, dCostBps) : null, [candles, strategy, dStopAtr, dTargetR, direction, symbol, dCostBps]);
  const comparison = useMemo(() => candles.length > 80 ? STRATEGIES.map((s) => ({ ...s, r: runBacktest(candles, s.id, dStopAtr, dTargetR, direction, 36, symbol, dCostBps).stats })) : [], [candles, dStopAtr, dTargetR, direction, symbol, dCostBps]);
  const s = bt?.stats;

  const verdict = !s ? "" : s.count < 10
    ? `Only ${s.count} trades in the window — that's an anecdote, not a sample. Widen the timeframe or look at a busier instrument before drawing conclusions.`
    : s.expectancy > 0.15 && s.profitFactor > 1.3
      ? `This held up: ${signed(s.expectancy)}R per trade after costs across ${s.count} trades, with a worst streak of ${s.worstStreak} losses. Promising enough to paper-trade — not proven enough to size up on.`
      : s.expectancy > 0
        ? `Barely above water at ${signed(s.expectancy)}R per trade. After real slippage and the odd fat-fingered entry, that edge probably isn't there. Tighten the filter or change the target.`
        : `This loses money on this window (${signed(s.expectancy)}R/trade, profit factor ${s.profitFactor.toFixed(2)}). Better to learn that here than with rent money. Try the opposite regime play or a different timeframe.`;

  const curve = bt?.curve ?? [];
  const min = Math.min(...curve.map((p) => p.v), 10000), max = Math.max(...curve.map((p) => p.v), 10000);
  const pts = curve.map((p, i) => `${curve.length > 1 ? (i / (curve.length - 1)) * 900 : 0},${245 - ((p.v - min) / (max - min || 1)) * 215}`).join(" ");

  return (
    <div className="view-3d scene-3d mx-auto max-w-[1500px] px-3 pb-20 pt-8 sm:px-5">
      <p className="font-mono text-[9px] font-bold uppercase tracking-[.1em] text-cyan-400">
        02 · Backtest telemetry lab {source ? `· 1,000 candles · ${feedBadgeLabel(source)}${isLiveFeed(source) ? " live" : " fallback"}` : ""}
      </p>
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[.06] pb-4">
        <div>
          <h1 className="mt-1 display-tight font-display text-[30px] font-extrabold leading-[.95] text-zinc-50 sm:text-[34px]">
            Strategy Simulation &amp; Friction Testing
          </h1>
          <p className="mt-2 max-w-xl text-xs leading-relaxed text-zinc-400">
            Signals print on the close, fill on the <b className="text-zinc-200">next open</b>, and stops take precedence over targets inside each bar. Full round-trip fees and slippage deducted.
          </p>
        </div>
      </div>

      <div className="mt-5 grid gap-3 lg:grid-cols-[340px_1fr]">
        <div className="space-y-3">
          <Panel title="Configuration Parameters">
            <label className={labelCls}>Instrument</label>
            <select value={symbol} onChange={(e) => setSymbol(e.target.value)} className={inputCls}>
              <GroupedInstrumentOptions />
            </select>
            <label className={`${labelCls} mt-3.5`}>Timeframe</label>
            <div className="flex flex-wrap gap-1">
              {TIMEFRAMES.map((t) => (
                <button
                  key={t.id}
                  onClick={() => setTf(t.id)}
                  className={`rounded px-2.5 py-1 font-mono text-xs font-bold transition ${
                    tf === t.id
                      ? "bg-cyan-500/20 text-cyan-200 border border-cyan-400/40 shadow-[0_0_8px_rgba(0,240,255,0.15)]"
                      : "border border-white/[.08] text-zinc-400 hover:text-white"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <label className={`${labelCls} mt-4`}>Strategy Engine</label>
            <div className="space-y-1.5">
              {STRATEGIES.map((x) => (
                <button
                  key={x.id}
                  onClick={() => setStrategy(x.id)}
                  className={`w-full rounded-lg border p-2.5 text-left transition ${
                    strategy === x.id
                      ? "border-cyan-400/50 bg-cyan-500/10 shadow-[0_0_12px_rgba(0,240,255,0.1)]"
                      : "border-white/[.08] glass hover:border-white/20"
                  }`}
                >
                  <span className="flex items-center justify-between font-display text-xs font-bold text-zinc-100">
                    {x.name}
                    {strategy === x.id && <Play size={11} className="text-cyan-300" />}
                  </span>
                  <span className="mt-0.5 block text-[11px] leading-relaxed text-zinc-400">{x.desc}</span>
                </button>
              ))}
            </div>
            {[
              { l: `Stop Distance — ${stopAtr.toFixed(1)}× ATR`, v: stopAtr, set: setStopAtr, min: 0.5, max: 2.5, step: 0.1, hint: "Tighter stops win less often but provide higher R if sustained." },
              { l: `Target Multiple — ${targetR.toFixed(1)}R`, v: targetR, set: setTargetR, min: 0.6, max: 4, step: 0.2, hint: "Low R targets often fail under fees + slippage drag." },
              { l: `Spread / Friction — ${formatSpreadCost(symbol, candles[candles.length - 1]?.c, costBps)}`, v: costBps, set: setCostBps, min: 0.4, max: 30, step: 0.2, hint: `${categoryLabel(inst.category, true)} default for ${inst.short} is ${inst.costBps} bps round trip.` },
            ].map((x) => (
              <div key={x.l} className="mt-4">
                <label className={labelCls}>{x.l}</label>
                <input type="range" className="w-full" min={x.min} max={x.max} step={x.step} value={x.v} onChange={(e) => x.set(+e.target.value)} />
                <p className="mt-0.5 font-mono text-[9.5px] text-zinc-500">{x.hint}</p>
              </div>
            ))}
            <label className={`${labelCls} mt-4`}>Direction Bias</label>
            <div className="grid grid-cols-3 gap-1 rounded-md border border-white/[.06] glass p-0.5">
              {(["both", "long", "short"] as const).map((d) => (
                <button
                  key={d}
                  onClick={() => setDirection(d)}
                  className={`rounded py-1 font-mono text-[10.5px] font-bold uppercase transition ${
                    direction === d
                      ? "bg-cyan-500/20 text-cyan-200 border border-cyan-400/40 shadow-[0_0_8px_rgba(0,240,255,0.15)]"
                      : "text-zinc-400 hover:text-white"
                  }`}
                >
                  {d}
                </button>
              ))}
            </div>
          </Panel>
          <Panel title="Comparative Strategy Baseline" sub="Same candle sample & friction assumptions">
            <div className="space-y-1.5">
              {comparison.map((c) => (
                <button
                  key={c.id}
                  onClick={() => setStrategy(c.id)}
                  className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left transition ${
                    strategy === c.id
                      ? "border-cyan-400/50 bg-cyan-500/10 shadow-[0_0_10px_rgba(0,240,255,0.1)]"
                      : "border-white/[.06] glass hover:border-white/15"
                  }`}
                >
                  <span>
                    <span className="block text-xs font-bold text-zinc-100">{c.name}</span>
                    <span className="font-mono text-[9.5px] tabular-nums text-zinc-400">{c.r.count} trades · {c.r.winRate.toFixed(0)}% win</span>
                  </span>
                  <span className={`font-mono text-xs font-bold tabular-nums ${c.r.netR >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                    {signed(c.r.netR, 1)}R
                  </span>
                </button>
              ))}
            </div>
          </Panel>
        </div>

        <div className="min-w-0 space-y-3">
          {loading || !bt || !s ? (
            <Panel>
              <div className="grid h-72 place-items-center text-zinc-500">
                <span className="flex items-center gap-2 font-mono text-xs text-cyan-300">
                  <Loader2 className="animate-spin text-cyan-400" size={16} /> EXECUTING 1,000 CANDLE BACKTEST…
                </span>
              </div>
            </Panel>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
                {[
                  ["Net Outcome", `${signed(s.netR, 1)}R`, s.netR >= 0 ? "text-emerald-400" : "text-rose-400", `${s.count} trades · 1% risk → ${fmtUsd(s.finalEquity)}`],
                  ["Win Rate", `${s.winRate.toFixed(0)}%`, "text-zinc-100", `avg win ${signed(s.avgWin)}R · loss ${signed(s.avgLoss)}R`],
                  ["Expectancy / Trade", `${signed(s.expectancy)}R`, s.expectancy >= 0 ? "text-emerald-400" : "text-rose-400", `profit factor ${s.profitFactor.toFixed(2)}`],
                  ["Max Drawdown", `−${s.maxDd.toFixed(1)}%`, "text-amber-300", `worst streak ${s.worstStreak} · avg hold ${s.avgBars.toFixed(0)} bars`],
                ].map(([k, v, cls, sub]) => (
                  <TiltCard key={k} max={5} lift={7} className="rounded-xl border border-white/[.08] glass p-3.5 shadow-sm">
                    <p className="micro-label text-cyan-400/80">{k}</p>
                    <p className={`price-hero mt-1 font-mono text-2xl font-bold leading-tight tabular-nums ${cls}`}>{v}</p>
                    <p className="mt-1 font-mono text-[10.5px] tabular-nums text-zinc-400">{sub}</p>
                  </TiltCard>
                ))}
              </div>

              <Panel
                title={`Cumulative Equity Curve · ${instrument(symbol).label} ${tf}`}
                sub="Initial capital $10,000 · 1% risk allocation · round-trip spread + fees included"
                right={<span className="font-mono text-[9.5px] tabular-nums text-zinc-400">LONG {signed(s.longR, 1)}R · SHORT {signed(s.shortR, 1)}R</span>}
              >
                {bt.trades.length ? (
                  <div className="relative">
                    <svg viewBox="0 0 900 265" className="w-full">
                      {[0, 1, 2, 3, 4].map((g) => (
                        <line key={g} x1="0" x2="900" y1={20 + g * 56} y2={20 + g * 56} stroke="rgba(255,255,255,0.04)" />
                      ))}
                      <line x1="0" x2="900" y1={245 - ((10000 - min) / (max - min || 1)) * 215} y2={245 - ((10000 - min) / (max - min || 1)) * 215} stroke="rgba(0,240,255,0.3)" strokeDasharray="4 4" />
                      <polyline points={`${pts} 900,265 0,265`} fill={s.netR >= 0 ? "rgba(46,230,168,0.08)" : "rgba(255,80,101,0.08)"} />
                      <polyline points={pts} fill="none" stroke={s.netR >= 0 ? "#2ee6a8" : "#ff5065"} strokeWidth="2" strokeLinejoin="round" />
                      {curve.map((p, i) => i > 0 && (
                        <circle key={i} cx={(i / (curve.length - 1)) * 900} cy={245 - ((p.v - min) / (max - min || 1)) * 215} r="2.2" fill={bt.trades[i - 1].r > 0 ? "#2ee6a8" : "#ff5065"} />
                      ))}
                    </svg>
                    <span className="absolute right-1 top-0 font-mono text-[9.5px] tabular-nums text-zinc-400">peak {fmtUsd(max)}</span>
                    <span className="absolute bottom-0 right-1 font-mono text-[9.5px] tabular-nums text-zinc-400">low {fmtUsd(min)}</span>
                  </div>
                ) : (
                  <Empty icon={<FlaskConical size={18} />} title="Zero Strategy Triggers" body="Conditions were not met on this sample window. Test a faster timeframe or more volatile pair." />
                )}
                <div className="mt-3 rounded-lg border border-cyan-500/20 bg-cyan-500/[.04] p-3 text-xs leading-relaxed text-zinc-300">
                  <span className="mr-2 font-mono text-[9px] font-bold uppercase tracking-[.1em] text-cyan-300">Quant Verdict</span>
                  {verdict}
                </div>
                <p className="mt-2 font-mono text-[10px] leading-relaxed text-zinc-400">
                  Friction drag averaged <b className="text-zinc-200">{s.avgCostR.toFixed(2)}R/trade</b> (gross before friction: {signed(s.grossR, 1)}R). Tight scalping stops are often consumed entirely by spread and exchange fees.
                </p>
              </Panel>

              <Panel title={`Trade-by-Trade Execution Log · ${bt.trades.length} trades`} pad={false}>
                <div className="cv-list max-h-[360px] overflow-auto">
                  <table className="w-full min-w-[700px] text-left font-mono text-[11px] tabular-nums">
                    <thead className="sticky top-0 glass text-[8.5px] uppercase tracking-[.1em] text-zinc-400 border-b border-white/[.06]">
                      <tr>
                        {["TIMESTAMP", "SIDE", "ENTRY", "STOP", "TARGET", "EXIT", "HOLD", "EXIT REASON", "OUTCOME"].map((h) => (
                          <th key={h} className="px-3.5 py-2 font-bold">{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {[...bt.trades].reverse().map((t, i) => (
                        <tr key={i} className="border-t border-white/[.04] text-zinc-300 hover:bg-white/[.075]">
                          <td className="px-3.5 py-1.5 text-zinc-400">{new Date(t.t).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</td>
                          <td className={`px-3.5 py-1.5 font-bold ${t.side === "LONG" ? "text-emerald-400" : "text-rose-400"}`}>{t.side}</td>
                          <td className="px-3.5 py-1.5">{fmtPrice(t.entry, symbol)}</td>
                          <td className="px-3.5 py-1.5 text-zinc-400">{fmtPrice(t.stop, symbol)}</td>
                          <td className="px-3.5 py-1.5 text-zinc-400">{fmtPrice(t.target, symbol)}</td>
                          <td className="px-3.5 py-1.5">{fmtPrice(t.exit, symbol)}</td>
                          <td className="px-3.5 py-1.5 text-zinc-400">{t.bars}b</td>
                          <td className="px-3.5 py-1.5 text-zinc-300">{t.reason}</td>
                          <td className={`px-3.5 py-1.5 font-bold ${t.r >= 0 ? "text-emerald-400" : "text-rose-400"}`}>{signed(t.r)}R</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Panel>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/* ============================== JOURNAL ============================== */
export function Journal({ trades, setTrades, alerts, setAlerts, reads, tickers, notify, goDesk, onOpen }: {
  trades: Trade[]; setTrades: (t: Trade[]) => void; alerts: PriceAlert[]; setAlerts: (a: PriceAlert[]) => void;
  reads: SavedRead[]; tickers: Ticker[]; notify: (m: string) => void; goDesk: () => void; onOpen: (s: string) => void;
}) {
  const [exits, setExits] = useState<Record<number, string>>({});
  const [filter, setFilter] = useState("ALL");
  const [manual, setManual] = useState({ symbol: "BTCUSDT", side: "LONG", entry: "", stop: "", target: "", risk: "100", notes: "" });
  const [busy, setBusy] = useState(false);

  const closed = trades.filter((t) => t.status === "CLOSED");
  const live = trades.filter((t) => t.status !== "CLOSED");
  const wins = closed.filter((t) => (t.rMultiple ?? 0) > 0);
  const netR = closed.reduce((a, t) => a + (t.rMultiple ?? 0), 0);
  const netPnl = closed.reduce((a, t) => a + (t.pnl ?? 0), 0);
  const grossW = wins.reduce((a, t) => a + (t.rMultiple ?? 0), 0);
  const grossL = Math.abs(closed.filter((t) => (t.rMultiple ?? 0) <= 0).reduce((a, t) => a + (t.rMultiple ?? 0), 0));
  const priceOf = (sym: string) => tickers.find((t) => t.symbol === sym)?.price;
  const cumR = useMemo(() => {
    const res = [0];
    let acc = 0;
    for (let i = trades.length - 1; i >= 0; i--) {
      const t = trades[i];
      if (t.status !== "CLOSED") continue;
      acc += t.rMultiple ?? 0;
      res.push(acc);
    }
    return res;
  }, [trades]);

  const act = async (fn: () => Promise<void>) => { setBusy(true); try { await fn(); } finally { setBusy(false); } };
  const patch = async (body: unknown) => {
    const r = await fetch("/api/trades", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const d = await r.json();
    if (!r.ok) { notify(d.error ?? "That didn't go through."); return null; }
    setTrades(trades.map((t) => t.id === d.trade.id ? d.trade : t)); return d.trade as Trade;
  };
  const closeTrade = (t: Trade, atMarket: boolean) => act(async () => {
    const exit = atMarket ? priceOf(t.symbol) : Number(exits[t.id]);
    if (!exit) { notify("Enter an exit price, or close at market."); return; }
    const row = await patch({ id: t.id, exitPrice: exit });
    if (row) notify(`Closed ${instrument(t.symbol).label} at ${fmtPrice(exit, t.symbol)} — ${signed(row.rMultiple ?? 0)}R (${fmtUsd(row.pnl ?? 0)} paper, costs included).`);
  });
  const addManual = () => act(async () => {
    const entry = Number(manual.entry), stop = Number(manual.stop), target = Number(manual.target), risk = Number(manual.risk);
    if (![entry, stop, target].every((n) => n > 0) || entry === stop) { notify("Entry, stop and target all need real prices."); return; }
    if (manual.side === "LONG" && !(stop < entry && target > entry)) { notify("For a long, the stop belongs below entry and the target above it."); return; }
    if (manual.side === "SHORT" && !(stop > entry && target < entry)) { notify("For a short, the stop belongs above entry and the target below it."); return; }
    const r = await fetch("/api/trades", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ symbol: manual.symbol, side: manual.side, entry, stop, target, quantity: risk / Math.abs(entry - stop), riskAmount: risk, status: "OPEN", thesis: "Manual journal entry", notes: manual.notes, timeframe: "manual" }) });
    const d = await r.json();
    if (r.ok) { setTrades([d.trade, ...trades]); setManual({ ...manual, entry: "", stop: "", target: "", notes: "" }); notify("Trade journalled. Future you says thanks."); }
    else notify(d.error);
  });

  const shownClosed = closed.filter((t) => filter === "ALL" || (filter === "WINS" ? (t.rMultiple ?? 0) > 0 : (t.rMultiple ?? 0) <= 0));

  return (
    <div className="view-3d scene-3d mx-auto max-w-[1500px] px-3 pb-20 pt-8 sm:px-5">
      <p className="font-mono text-[9px] font-bold uppercase tracking-[.1em] text-cyan-400">03 · Paper journal &amp; telemetry alerts</p>
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[.06] pb-4">
        <div>
          <h1 className="mt-1 display-tight font-display text-[30px] font-extrabold leading-[.95] text-zinc-50 sm:text-[34px]">
            Execution Log &amp; Expectancy Telemetry
          </h1>
          <p className="mt-2 max-w-xl text-xs leading-relaxed text-zinc-400">
            Audit your edge with strict metrics: expectancy per trade, profit factor, marked R-multiples, and active alert monitors.
          </p>
        </div>
        <button
          onClick={goDesk}
          className="flex items-center gap-2 rounded-lg bg-gradient-to-r from-cyan-400 to-teal-400 px-4 py-2 font-mono text-xs font-bold text-slate-950 shadow-[0_0_12px_rgba(0,240,255,0.25)] transition hover:brightness-110 active:scale-95"
        >
          Desk Telemetry <ArrowRight size={14} />
        </button>
      </div>

      <BehaviorInsights refreshKey={closed.length} />

      <div className="mt-5 grid grid-cols-2 gap-2.5 lg:grid-cols-5">
        {[
          ["Net R", `${signed(netR, 1)}R`, netR >= 0 ? "text-emerald-400" : "text-rose-400", `${fmtUsd(netPnl)} paper`],
          ["Win Rate", closed.length ? `${((wins.length / closed.length) * 100).toFixed(0)}%` : "—", "text-zinc-100", `${wins.length}W / ${closed.length - wins.length}L closed`],
          ["Expectancy", closed.length ? `${signed(netR / closed.length)}R` : "—", "text-cyan-300 font-bold", `PF ${grossL ? (grossW / grossL).toFixed(2) : "—"}`],
          ["Open / Planned", `${trades.filter((t) => t.status === "OPEN").length} / ${trades.filter((t) => t.status === "PLANNED").length}`, "text-zinc-200", `${fmtUsd(live.reduce((a, t) => a + t.riskAmount, 0))} at risk`],
          ["Sample Count", String(closed.length), closed.length >= 30 ? "text-emerald-400" : "text-amber-300", closed.length >= 30 ? "Statistically meaningful" : "Sample building (< 30)"],
        ].map(([k, v, cls, sub]) => (
          <TiltCard key={k} max={5} lift={7} className="rounded-xl border border-white/[.08] glass p-3.5 shadow-sm">
            <p className="micro-label text-cyan-400/80">{k}</p>
            <p className={`price-hero mt-1 font-mono text-2xl font-bold leading-tight tabular-nums ${cls}`}>{v}</p>
            <p className="mt-1 font-mono text-[10.5px] tabular-nums text-zinc-400">{sub}</p>
          </TiltCard>
        ))}
      </div>
      {closed.length > 1 && (
        <div className="mt-3 flex items-center gap-4 overflow-hidden rounded-xl border border-white/[.08] glass px-4 py-3">
          <span className="shrink-0 font-mono text-[9.5px] font-bold uppercase tracking-[.1em] text-zinc-400">Cumulative R</span>
          <Spark data={cumR} w={560} h={44} up={netR >= 0} />
          <span className="ml-auto hidden font-mono text-[9.5px] tabular-nums text-zinc-400 sm:block">
            best {signed(Math.max(...closed.map((t) => t.rMultiple ?? 0)))}R · worst {signed(Math.min(...closed.map((t) => t.rMultiple ?? 0)))}R
          </span>
        </div>
      )}

      <div className="mt-3 grid items-start gap-3 lg:grid-cols-[1fr_360px]">
        <div className="min-w-0 space-y-3">
          <Panel title={`Working Positions · ${live.length}`} sub="Marked against real-time feed. Planned limits convert to positions on activation.">
            {!live.length ? (
              <Empty
                icon={<BookOpen size={18} />}
                title="Zero Active Trades"
                body="Save a setup from the desk with stop and target pre-calculated. Discipline starts before entry."
                action={<button onClick={goDesk} className="rounded-lg bg-cyan-400 px-4 py-2 font-mono text-xs font-bold text-black hover:bg-cyan-300">Open Desk</button>}
              />
            ) : (
              <div className="space-y-2.5">
                {live.map((t) => {
                  const mark = priceOf(t.symbol) ?? t.entry;
                  const dir = t.side === "LONG" ? 1 : -1;
                  const rNow = ((mark - t.entry) * dir) / Math.abs(t.entry - t.stop);
                  const prog = clamp(((mark - t.stop) / (t.target - t.stop)) * 100, 0, 100);
                  const stopHit = dir > 0 ? mark <= t.stop : mark >= t.stop;
                  const targetHit = dir > 0 ? mark >= t.target : mark <= t.target;
                  return (
                    <article key={t.id} className="rounded-xl border border-white/[.08] glass p-3.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <button onClick={() => onOpen(t.symbol)} className="font-display text-base font-bold text-zinc-100 hover:text-cyan-300 transition">
                          {instrument(t.symbol).label}
                        </button>
                        <BiasBadge bias={t.side} grade={t.grade} />
                        <span className={`rounded px-1.5 py-0.5 font-mono text-[8.5px] font-bold tracking-widest ${t.status === "OPEN" ? "bg-cyan-500/20 text-cyan-200 border border-cyan-400/30" : "border border-amber-400/40 text-amber-200"}`}>
                          {t.status}
                        </span>
                        <span className="font-mono text-[9.5px] tabular-nums text-zinc-500">
                          {t.timeframe} · {t.confidence ? `${t.confidence}% conf · ` : ""}{new Date(t.createdAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                        </span>
                        <span className={`ml-auto font-mono text-base font-bold tabular-nums ${t.status !== "OPEN" ? "text-zinc-500" : rNow >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                          {t.status === "OPEN" ? `${signed(rNow)}R` : "PENDING"}
                        </span>
                      </div>
                      {(stopHit || targetHit) && t.status === "OPEN" && (
                        <p className={`mt-2 rounded-md px-3 py-1.5 font-mono text-xs font-semibold ${targetHit ? "border border-emerald-500/30 bg-emerald-500/10 text-emerald-200" : "border border-rose-500/30 bg-rose-500/10 text-rose-200"}`}>
                          {targetHit ? "Target multiple reached. Bank the scalp." : "Price crossed stop loss. Invalidation confirmed."}
                        </p>
                      )}
                      <div className="mt-2.5 grid grid-cols-2 gap-1.5 font-mono text-[10.5px] tabular-nums sm:grid-cols-5">
                        {[["Entry", fmtPrice(t.entry, t.symbol)], ["Stop", fmtPrice(t.stop, t.symbol)], ["Target", fmtPrice(t.target, t.symbol)], ["Mark", fmtPrice(mark, t.symbol)], ["Size / Risk", `${fmtQty(t.quantity)} · ${fmtUsd(t.riskAmount)}`]].map(([k, v]) => (
                          <div key={k} className="rounded border border-white/[.04] glass px-2.5 py-1.5">
                            <p className="text-[7.5px] uppercase tracking-wider text-zinc-500">{k}</p>
                            <p className={`mt-0.5 font-bold ${k === "Stop" ? "text-rose-400" : k === "Target" ? "text-emerald-400" : "text-zinc-200"}`}>{v}</p>
                          </div>
                        ))}
                      </div>
                      <div className="relative mt-2.5 h-1.5 rounded-full border border-white/[.08] glass-soft overflow-hidden">
                        <div className="absolute inset-0 bg-gradient-to-r from-rose-500 via-slate-700 to-emerald-400 opacity-60" />
                        <span className="absolute top-0 bottom-0 w-2 -translate-x-1/2 bg-white shadow-[0_0_6px_rgba(255,255,255,1)]" style={{ left: `${prog}%` }} />
                      </div>
                      <div className="mt-1 flex justify-between font-mono text-[8.5px] tabular-nums text-zinc-500">
                        <span>STOP {fmtPrice(t.stop, t.symbol)}</span>
                        <span>TARGET {fmtPrice(t.target, t.symbol)}</span>
                      </div>
                      {t.thesis && <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-zinc-400">{t.thesis}</p>}
                      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                        {t.status === "PLANNED" ? (
                          <button
                            disabled={busy}
                            onClick={() => act(async () => {
                              const row = await patch({ id: t.id, action: "activate" });
                              if (row) notify("Limit treated as filled. Trade is OPEN.");
                            })}
                            className="rounded-lg bg-cyan-400 px-3 py-1.5 font-mono text-xs font-bold text-black hover:bg-cyan-300"
                          >
                            Mark Filled
                          </button>
                        ) : (
                          <>
                            <input
                              value={exits[t.id] ?? ""}
                              onChange={(e) => setExits({ ...exits, [t.id]: e.target.value })}
                              placeholder={`Exit price (${fmtPrice(mark, t.symbol)})`}
                              className="w-40 rounded-lg border border-white/10 glass px-2.5 py-1.5 font-mono text-xs text-white outline-none focus:border-cyan-400/60"
                            />
                            <button
                              disabled={busy}
                              onClick={() => closeTrade(t, false)}
                              className="rounded-lg border border-white/15 px-3 py-1.5 font-mono text-xs font-bold text-zinc-200 hover:border-cyan-400/60"
                            >
                              Close at price
                            </button>
                            <button
                              disabled={busy}
                              onClick={() => closeTrade(t, true)}
                              className="rounded-lg bg-white px-3 py-1.5 font-mono text-xs font-bold text-black hover:bg-cyan-300"
                            >
                              Close market
                            </button>
                          </>
                        )}
                        <button
                          aria-label="Delete trade"
                          onClick={() => act(async () => {
                            await fetch(`/api/trades?id=${t.id}`, { method: "DELETE" });
                            setTrades(trades.filter((x) => x.id !== t.id));
                            notify("Record deleted.");
                          })}
                          className="ml-auto grid h-7 w-7 place-items-center rounded text-zinc-500 hover:bg-rose-500/10 hover:text-rose-300"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </Panel>

          <Panel
            title="Closed Execution History"
            pad={false}
            right={
              <div className="flex gap-1">
                {["ALL", "WINS", "LOSSES"].map((f) => (
                  <button
                    key={f}
                    onClick={() => setFilter(f)}
                    className={`rounded px-2.5 py-0.5 font-mono text-[9.5px] font-bold ${
                      filter === f ? "bg-cyan-400 text-black" : "border border-white/10 text-zinc-400"
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
            }
          >
            {!shownClosed.length ? (
              <p className="p-5 text-xs text-zinc-500 font-mono">No closed trades recorded yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[660px] text-left font-mono text-[11px] tabular-nums">
                  <thead className="glass text-[8.5px] uppercase tracking-[.1em] text-zinc-500 border-b border-white/[.06]">
                    <tr>
                      {["CLOSED AT", "MARKET", "SIDE", "ENTRY → EXIT", "GRADE", "PNL", "RESULT", ""].map((h) => (
                        <th key={h} className="px-3.5 py-2">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {shownClosed.map((t) => (
                      <tr key={t.id} className="border-t border-white/[.04] text-zinc-300">
                        <td className="px-3.5 py-2 text-zinc-500">
                          {t.closedAt ? new Date(t.closedAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—"}
                        </td>
                        <td className="px-3.5 py-2 font-bold text-zinc-100">{instrument(t.symbol).label} <span className="text-zinc-500 text-[10px]">{t.timeframe}</span></td>
                        <td className={`px-3.5 py-2 font-bold ${t.side === "LONG" ? "text-emerald-400" : "text-rose-400"}`}>{t.side}</td>
                        <td className="px-3.5 py-2">{fmtPrice(t.entry, t.symbol)} → {fmtPrice(t.exitPrice, t.symbol)}</td>
                        <td className="px-3.5 py-2">{t.grade}{t.confidence ? ` · ${t.confidence}%` : ""}</td>
                        <td className="px-3.5 py-2">{fmtUsd(t.pnl ?? 0)}</td>
                        <td className={`px-3.5 py-2 font-bold ${(t.rMultiple ?? 0) >= 0 ? "text-emerald-400" : "text-rose-400"}`}>{signed(t.rMultiple ?? 0)}R</td>
                        <td className="px-2 py-2 text-right">
                          <button
                            aria-label="Delete"
                            onClick={() => act(async () => {
                              await fetch(`/api/trades?id=${t.id}`, { method: "DELETE" });
                              setTrades(trades.filter((x) => x.id !== t.id));
                            })}
                            className="text-zinc-600 hover:text-rose-400"
                          >
                            <Trash2 size={12} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>

        <div className="space-y-3">
          <Panel title="Manual Trade Logging" sub="Log outside executions to audit discipline">
            <div className="grid grid-cols-2 gap-2">
              <div className="col-span-2">
                <label className={labelCls}>Instrument</label>
                <select value={manual.symbol} onChange={(e) => setManual({ ...manual, symbol: e.target.value })} className={inputCls}>
                  <GroupedInstrumentOptions />
                </select>
              </div>
              <div className="col-span-2 grid grid-cols-2 gap-1 rounded-md border border-white/[.06] glass p-0.5">
                {["LONG", "SHORT"].map((side) => (
                  <button
                    key={side}
                    onClick={() => setManual({ ...manual, side })}
                    className={`rounded py-1.5 font-mono text-[10.5px] font-bold transition ${
                      manual.side === side ? side === "LONG" ? "bg-emerald-500/20 text-emerald-300 border border-emerald-400/40" : "bg-rose-500/20 text-rose-300 border border-rose-400/40" : "text-zinc-400"
                    }`}
                  >
                    {side}
                  </button>
                ))}
              </div>
              {([["entry", "Entry"], ["stop", "Stop"], ["target", "Target"], ["risk", "Risk $"]] as const).map(([k, l]) => (
                <div key={k}>
                  <label className={labelCls}>{l}</label>
                  <input
                    type="number"
                    value={manual[k]}
                    onChange={(e) => setManual({ ...manual, [k]: e.target.value })}
                    className={inputCls}
                    placeholder={k === "entry" && priceOf(manual.symbol) ? fmtPrice(priceOf(manual.symbol), manual.symbol) : "0.00"}
                  />
                </div>
              ))}
              <div className="col-span-2">
                <label className={labelCls}>Thesis / Notes</label>
                <textarea
                  value={manual.notes}
                  onChange={(e) => setManual({ ...manual, notes: e.target.value })}
                  rows={2}
                  className={`${inputCls} font-sans`}
                  placeholder="Pullback retest, structure break, or emotional entry?"
                />
              </div>
            </div>
            <button
              disabled={busy}
              onClick={addManual}
              className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg bg-gradient-to-r from-cyan-400 to-teal-400 py-2 font-mono text-xs font-bold text-slate-950 transition hover:brightness-110 disabled:opacity-50"
            >
              <Plus size={13} /> Add to Journal
            </button>
          </Panel>

          <Panel title={`Price Alerts · ${alerts.filter((a) => a.active).length} armed`} sub="Monitored live on feed tick">
            {!alerts.length ? (
              <p className="flex gap-2 text-xs leading-relaxed text-zinc-400">
                <Bell size={14} className="mt-0.5 shrink-0 text-cyan-400" />
                No alerts configured. Arm one from structural levels or the entry zone.
              </p>
            ) : (
              <div className="space-y-1.5">
                {alerts.map((a) => (
                  <div key={a.id} className={`flex items-center gap-2.5 rounded-lg border px-3 py-2 transition ${a.active ? "border-cyan-400/25 bg-cyan-500/[.03]" : "border-white/[.04] opacity-40"}`}>
                    <Bell size={13} className={a.active ? "text-cyan-300" : "text-zinc-600"} />
                    <div className="min-w-0 flex-1 font-mono tabular-nums">
                      <p className="text-xs font-bold text-zinc-100">{instrument(a.symbol).label} {a.condition === "ABOVE" ? "≥" : "≤"} {fmtPrice(a.price, a.symbol)}</p>
                      <p className="truncate text-[10.5px] text-zinc-500">{a.note || "Price alert"} · now {fmtPrice(priceOf(a.symbol), a.symbol)}</p>
                    </div>
                    <button
                      onClick={() => act(async () => {
                        const r = await fetch("/api/alerts", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: a.id, active: !a.active }) });
                        const d = await r.json();
                        setAlerts(alerts.map((x) => x.id === a.id ? d.alert : x));
                      })}
                      className="font-mono text-[8.5px] font-bold tracking-wider text-zinc-400 hover:text-white"
                    >
                      {a.active ? "MUTE" : "ARM"}
                    </button>
                    <button
                      aria-label="Delete alert"
                      onClick={() => act(async () => {
                        await fetch(`/api/alerts?id=${a.id}`, { method: "DELETE" });
                        setAlerts(alerts.filter((x) => x.id !== a.id));
                      })}
                      className="text-zinc-600 hover:text-rose-400"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </Panel>

          <Panel title="Saved Analyst Reads" right={<RefreshCw size={12} className="text-zinc-600" />}>
            {!reads.length ? (
              <p className="text-xs leading-relaxed text-zinc-400">Pin reads from the desk to audit engine accuracy over time.</p>
            ) : (
              <div className="space-y-2">
                {reads.slice(0, 6).map((r) => (
                  <div key={r.id} className="rounded-lg border border-white/[.06] glass p-2.5">
                    <div className="flex flex-wrap items-center gap-1.5 font-mono">
                      <span className="font-display text-xs font-bold text-zinc-100">{instrument(r.symbol).label} {r.timeframe}</span>
                      <BiasBadge bias={r.bias} grade={r.grade} />
                      <span className="ml-auto text-[9.5px] tabular-nums text-zinc-400">{r.confidence}% · {fmtPrice(r.price, r.symbol)}</span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-zinc-400">{r.summary}</p>
                    <p className="mt-0.5 font-mono text-[8px] text-zinc-600">{new Date(r.createdAt).toLocaleString()}</p>
                  </div>
                ))}
              </div>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}
