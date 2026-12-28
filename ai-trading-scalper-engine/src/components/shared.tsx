"use client";

import { ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { clamp } from "@/lib/engine";

export type Ticker = {
  symbol: string;
  label: string;
  short: string;
  name: string;
  category?: "crypto" | "deriv" | "forex" | "indices";
  provider?: "binance" | "deriv" | "yahoo" | "sim";
  hasOrderBook?: boolean;
  decimals?: number;
  costBps?: number;
  price: number;
  change24h: number;
  high: number;
  low: number;
  volume: number;
  spark: number[];
  source: string;
};
export type Trade = {
  id: number; symbol: string; side: string; timeframe: string; entry: number; stop: number; target: number;
  quantity: number; riskAmount: number; status: string; exitPrice: number | null; pnl: number | null;
  rMultiple: number | null; confidence: number; grade: string; thesis: string; notes: string;
  createdAt: string; closedAt: string | null;
};
export type PriceAlert = { id: number; symbol: string; condition: string; price: number; note: string; active: boolean; createdAt: string };
export type SavedRead = { id: number; symbol: string; timeframe: string; bias: string; confidence: number; grade: string; price: number; summary: string; createdAt: string };

/* ---------------------------------------------------------------------------
   useInteractive3D — true only when pointer-tilt is appropriate for the device.
   Disabled for prefers-reduced-motion and touch/coarse pointers.
--------------------------------------------------------------------------- */
export function useInteractive3D(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    const coarse = window.matchMedia("(hover: none), (pointer: coarse)");
    const sync = () => setEnabled(!reduce.matches && !coarse.matches);
    sync();
    reduce.addEventListener?.("change", sync);
    coarse.addEventListener?.("change", sync);
    return () => {
      reduce.removeEventListener?.("change", sync);
      coarse.removeEventListener?.("change", sync);
    };
  }, []);
  return enabled;
}

/* ---------------------------------------------------------------------------
   TiltCard — GPU-composited 3D tilt with a cursor-tracked specular sheen.
   Rotations are capped (default ±5°) and only ever touch transform/opacity.
--------------------------------------------------------------------------- */
export function TiltCard({
  children,
  className = "",
  max = 5,
  lift = 6,
  sheen = true,
  style,
}: {
  children: ReactNode;
  className?: string;
  /** Maximum rotation in degrees on each axis. */
  max?: number;
  /** Z translation while hovered, in px. */
  lift?: number;
  sheen?: boolean;
  style?: React.CSSProperties;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const enabled = useInteractive3D();
  const raf = useRef<number | null>(null);

  const onMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!enabled) return;
      const el = ref.current;
      if (!el || e.pointerType === "touch") return;
      if (raf.current !== null) return;
      const { clientX, clientY } = e;
      raf.current = requestAnimationFrame(() => {
        raf.current = null;
        const cur = ref.current;
        if (!cur) return;
        const r = cur.getBoundingClientRect();
        if (!r.width || !r.height) return;
        const px = clamp((clientX - r.left) / r.width, 0, 1);
        const py = clamp((clientY - r.top) / r.height, 0, 1);
        cur.style.setProperty("--tilt-x", `${((0.5 - py) * max * 2).toFixed(2)}deg`);
        cur.style.setProperty("--tilt-y", `${((px - 0.5) * max * 2).toFixed(2)}deg`);
        cur.style.setProperty("--lift", `${lift}px`);
        cur.style.setProperty("--sheen-x", `${(px * 100).toFixed(1)}%`);
        cur.style.setProperty("--sheen-y", `${(py * 100).toFixed(1)}%`);
        cur.dataset.tilting = "true";
      });
    },
    [enabled, max, lift],
  );

  const onLeave = useCallback(() => {
    if (raf.current !== null) {
      cancelAnimationFrame(raf.current);
      raf.current = null;
    }
    const el = ref.current;
    if (!el) return;
    el.dataset.tilting = "false";
    el.style.setProperty("--tilt-x", "0deg");
    el.style.setProperty("--tilt-y", "0deg");
    el.style.setProperty("--lift", "0px");
  }, []);

  useEffect(() => {
    return () => {
      if (raf.current !== null) cancelAnimationFrame(raf.current);
    };
  }, []);

  return (
    <div
      ref={ref}
      onPointerMove={onMove}
      onPointerLeave={onLeave}
      onPointerCancel={onLeave}
      className={`tilt-card ${className}`}
      style={style}
    >
      <div className="relative" style={{ transformStyle: "preserve-3d" }}>{children}</div>
      {sheen && <span className="tilt-sheen" aria-hidden />}
      {sheen && <span className="tilt-rim" aria-hidden />}
    </div>
  );
}

/* ---------------------------------------------------------------------------
   useTickPulse — fires a short-lived pulse whenever a streamed value changes.
   Returns a generation counter so CSS animations can be re-triggered without
   touching layout (numeric readouts stay strictly tabular-nums).
--------------------------------------------------------------------------- */
export function useTickPulse(
  value: number | string | null | undefined,
  cooldownMs = 90,
): { pulse: boolean; gen: number } {
  const prev = useRef(value);
  const lastAt = useRef(0);
  const [state, setState] = useState<{ pulse: boolean; gen: number }>({ pulse: false, gen: 0 });

  useEffect(() => {
    if (prev.current === value) return;
    prev.current = value;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (now - lastAt.current < cooldownMs) return;
    lastAt.current = now;
    setState((s) => ({ pulse: true, gen: s.gen + 1 }));
    const t = setTimeout(() => setState((s) => (s.pulse ? { ...s, pulse: false } : s)), 560);
    return () => clearTimeout(t);
  }, [value, cooldownMs]);

  return state;
}

/* ---------------------------------------------------------------------------
   Panels
--------------------------------------------------------------------------- */
export function Panel({
  title,
  sub,
  right,
  children,
  className = "",
  pad = true,
  tilt = 0,
}: {
  title?: string;
  sub?: string;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
  pad?: boolean;
  /** Enable cursor-tilt (degrees). 0/false keeps the panel flat. */
  tilt?: number | boolean;
}) {
  const base = `glass overflow-hidden ${className}`;
  const body = (
    <>
      {title && (
        <header className="flex min-h-[48px] flex-wrap items-center justify-between gap-2 border-b border-white/[.06] bg-gradient-to-r from-cyan-500/[.03] via-transparent to-transparent px-5 py-2.5">
          <div className="flex items-center gap-2">
            <span className="h-1.5 w-1.5 rounded-full bg-cyan-400/80 shadow-[0_0_8px_rgba(0,240,255,0.6)]" />
            <div>
              <h2 className="font-mono text-[10px] font-bold uppercase tracking-[.16em] text-zinc-200">{title}</h2>
              {sub && <p className="mt-0.5 text-[11px] leading-[1.45] text-zinc-400">{sub}</p>}
            </div>
          </div>
          {right}
        </header>
      )}
      <div className={pad ? "p-5" : ""}>{children}</div>
    </>
  );
  if (tilt) {
    const max = typeof tilt === "number" ? tilt : 4;
    return (
      <TiltCard max={max} lift={5} className={base}>
        {body}
      </TiltCard>
    );
  }
  return <section className={base}>{body}</section>;
}

export function Spark({ data, w = 72, h = 26, up }: { data: number[]; w?: number; h?: number; up?: boolean }) {
  if (data.length < 2) return null;
  const min = Math.min(...data), max = Math.max(...data), range = max - min || 1;
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * w},${h - 2 - ((v - min) / range) * (h - 4)}`).join(" ");
  const positive = up ?? data[data.length - 1] >= data[0];
  const color = positive ? "#2ee6a8" : "#ff5065";
  return (
    <svg width={w} height={h} className="max-w-full shrink overflow-visible">
      <polyline points={`${pts} ${w},${h} 0,${h}`} fill={color} opacity=".12" stroke="none" />
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" />
      <circle cx={w} cy={h - 2 - ((data[data.length - 1] - min) / range) * (h - 4)} r="2.2" fill={color} />
    </svg>
  );
}

export function ScoreBar({ score, height = "h-1.5" }: { score: number; height?: string }) {
  const s = clamp(score, -100, 100);
  return (
    <div className={`relative ${height} w-full overflow-hidden rounded-full glass-soft border border-white/[.08]`}>
      <div className="absolute left-1/2 top-0 z-10 h-full w-px bg-white/40" />
      <div
        className={`absolute top-0 h-full rounded-full transition-all duration-300 ${
          s >= 0
            ? "bg-gradient-to-r from-emerald-500 to-teal-300 shadow-[0_0_8px_rgba(46,230,168,0.5)]"
            : "bg-gradient-to-l from-red-500 to-rose-400 shadow-[0_0_8px_rgba(255,80,101,0.5)]"
        }`}
        style={s >= 0 ? { left: "50%", width: `${s / 2}%` } : { right: "50%", width: `${Math.abs(s) / 2}%` }}
      />
    </div>
  );
}

export function BiasBadge({ bias, grade }: { bias: string; grade?: string }) {
  const cls =
    bias === "LONG"
      ? "border-emerald-400/40 bg-emerald-500/10 text-emerald-300 shadow-[0_0_12px_rgba(46,230,168,0.15)]"
      : bias === "SHORT"
      ? "border-red-400/40 bg-red-500/10 text-red-300 shadow-[0_0_12px_rgba(255,80,101,0.15)]"
      : "border-amber-400/30 bg-amber-400/[.08] text-amber-200 shadow-[0_0_12px_rgba(245,158,11,0.12)]";
  const label = bias === "LONG" ? "BUY · LONG" : bias === "SHORT" ? "SELL · SHORT" : "NO TRADE";
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-0.5 font-mono text-[9.5px] font-bold tracking-[.1em] tabular-nums ${cls}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${bias === "LONG" ? "bg-emerald-400" : bias === "SHORT" ? "bg-red-400" : "bg-amber-400"}`} />
      {label}
      {grade && grade !== "—" ? ` · ${grade}` : ""}
    </span>
  );
}

export const fmtQty = (q: number) =>
  !isFinite(q) ? "—" : q >= 1000 ? q.toLocaleString("en-US", { maximumFractionDigits: 0 }) : q >= 1 ? q.toFixed(3) : q >= 0.01 ? q.toFixed(5) : q.toFixed(7);
export const signed = (n: number, d = 2) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(d)}`;

export function Empty({ icon, title, body, action }: { icon: ReactNode; title: string; body: string; action?: ReactNode }) {
  return (
    <div className="grid place-items-center px-6 py-12 text-center">
      <div className="mb-3 grid h-12 w-12 place-items-center rounded-xl border border-cyan-500/25 bg-cyan-500/[.06] text-cyan-300 shadow-[0_0_20px_rgba(0,240,255,0.1)]">
        {icon}
      </div>
      <h3 className="font-display text-[15px] font-bold tracking-[-0.02em] text-zinc-100">{title}</h3>
      <p className="verdict-text mt-1.5 max-w-sm text-xs text-zinc-400">{body}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export const inputCls =
  "w-full rounded-lg border border-white/[.12] glass px-3 py-2 font-mono text-xs text-zinc-100 outline-none transition placeholder:text-zinc-600 focus:border-cyan-400/70 focus:ring-1 focus:ring-cyan-400/30";
export const labelCls = "mb-1 block font-mono text-[9px] font-bold uppercase tracking-[.16em] text-zinc-400";
