"use client";

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Analysis, Candle, candleClv, clamp, fmtPrice, instrument } from "@/lib/engine";
import { computeSMCCached } from "@/lib/smc";
import { Bell, Crosshair, Minus, Plus, Ruler, Scan, TrendingUp } from "lucide-react";

export type Overlays = { ema: boolean; vwap: boolean; bb: boolean; levels: boolean; plan: boolean; signals: boolean; smc: boolean };
export type ChartAlertLine = { id: number; price: number; condition: string; note: string };
export type LabelDensity = "minimal" | "full";
const LABEL_DENSITY_KEY = "talon-chart-label-density";

type ChartMode = "candles" | "line";
type ToolMode = "pan" | "measure" | "alert";
type SignalMark = { i: number; side: "BUY" | "SELL"; price: number; label: string; isActive?: boolean };
type MeasureBox = { i1: number; p1: number; i2: number; p2: number };

const UP = "#2ee6a8", DN = "#ff5065", MUT = "#8492a6", GRID = "rgba(255,255,255,0.04)";

function Chart({
  candles,
  a,
  overlays,
  alerts = [],
  onAddAlert,
  height = 572,
}: {
  candles: Candle[];
  a: Analysis;
  overlays: Overlays;
  alerts?: ChartAlertLine[];
  onAddAlert?: (price: number, note: string) => void;
  height?: number;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [w, setW] = useState(900);
  const [count, setCount] = useState(96);
  const [offset, setOffset] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const [cursorY, setCursorY] = useState<number | null>(null);
  const [chartMode, setChartMode] = useState<ChartMode>("candles");
  const [tool, setTool] = useState<ToolMode>("pan");
  const [measure, setMeasure] = useState<MeasureBox | null>(null);
  // Label density persists alongside other chart UI prefs (SSR-safe lazy init).
  const [labelDensity, setLabelDensity] = useState<LabelDensity>(() =>
    typeof window !== "undefined" && window.localStorage?.getItem(LABEL_DENSITY_KEY) === "minimal" ? "minimal" : "full",
  );
  useEffect(() => {
    try {
      window.localStorage?.setItem(LABEL_DENSITY_KEY, labelDensity);
    } catch {
      /* private mode */
    }
  }, [labelDensity]);

  const drag = useRef<{ x: number; offset: number } | null>(null);
  const measuring = useRef<{ i1: number; p1: number } | null>(null);
  const scaleRef = useRef({ top: 14, plotH: 450, plotW: 800, lo: 0, hi: 1, axisW: 80, viewLen: 96 });
  // Cached canvas font (getComputedStyle forces a sync style recalc — never per frame).
  const monoFamilyRef = useRef<string | null>(null);
  // rAF-throttled hover state: mousemove fires far faster than 60fps.
  const hoverRaf = useRef<number | null>(null);
  const lastWheelAt = useRef(0);

  useEffect(() => {
    if (!wrap.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(320, e.contentRect.width)));
    ro.observe(wrap.current);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    setOffset(0);
    setHover(null);
    setCursorY(null);
    setMeasure(null);
  }, [a.symbol, a.timeframe]);

  // Smooth wheel zoom without scrolling the page while hovering the chart
  useEffect(() => {
    const cv = canvas.current;
    if (!cv) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      // Throttle: one zoom step per ~80ms keeps pinch/scroll smooth.
      const now = performance.now();
      if (now - lastWheelAt.current < 80) return;
      lastWheelAt.current = now;
      const factor = e.deltaY > 0 ? 1.14 : 0.88;
      setCount((c) => clamp(Math.round(c * factor), 24, 260));
    };
    cv.addEventListener("wheel", onWheel, { passive: false });
    return () => cv.removeEventListener("wheel", onWheel);
  }, []);

  const end = Math.max(24, candles.length - offset);
  const start = Math.max(0, end - count);
  const view = candles.slice(start, end);
  const hoverCandle = hover !== null && view[hover] ? view[hover] : candles[candles.length - 1];
  const hoverGlobal = hover !== null && view[hover] ? start + hover : candles.length - 1;

  // Compute causal BUY / SELL markers from EMA 9/21 crossovers + VWAP/RSI confluence + live verdict.
  // Windowed to the visible bars: markers outside the viewport are never drawn.
  const signalMarks = useMemo<SignalMark[]>(() => {
    if (!overlays.signals || candles.length < 30) return [];
    const marks: SignalMark[] = [];
    const { ema9, ema21, vwap, rsi } = a.series;
    let lastSignalBar = -10;
    const scanFrom = Math.max(22, start - 8);
    for (let i = scanFrom; i < candles.length - 1; i++) {
      if (i - lastSignalBar < 7) continue;
      const crossUp = ema9[i - 1] <= ema21[i - 1] && ema9[i] > ema21[i];
      const crossDn = ema9[i - 1] >= ema21[i - 1] && ema9[i] < ema21[i];
      if (crossUp && candles[i].c >= vwap[i] * 0.998 && rsi[i] >= 46 && rsi[i] <= 76) {
        marks.push({ i, side: "BUY", price: candles[i].l, label: "BUY" });
        lastSignalBar = i;
      } else if (crossDn && candles[i].c <= vwap[i] * 1.002 && rsi[i] <= 54 && rsi[i] >= 24) {
        marks.push({ i, side: "SELL", price: candles[i].h, label: "SELL" });
        lastSignalBar = i;
      }
    }
    // Live active desk verdict marker on the current candle
    if (a.bias === "LONG" || a.bias === "SHORT") {
      const idx = candles.length - 1;
      const side = a.bias === "LONG" ? "BUY" : "SELL";
      marks.push({
        i: idx,
        side,
        price: side === "BUY" ? candles[idx].l : candles[idx].h,
        label: `${side}${a.grade !== "—" ? ` ${a.grade}` : ""}`,
        isActive: true,
      });
    }
    return marks;
  }, [overlays.signals, candles, a.series, a.bias, a.grade, start]);

  const instMeta = instrument(a.symbol);
  const isProxy = !instMeta.hasOrderBook;
  const fp = (p: number) => fmtPrice(p, instMeta.decimals);
  const liveAxisW = Math.max(74, Math.min(108, fp(candles[candles.length - 1]?.c ?? 0).length * 6.8 + 18));

  useEffect(() => {
    const cv = canvas.current;
    if (!cv || !view.length) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = w * dpr;
    cv.height = height * dpr;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, height);

    if (!monoFamilyRef.current) {
      const monoVar = getComputedStyle(document.documentElement).getPropertyValue("--font-jbmono").trim();
      monoFamilyRef.current = `${monoVar ? `${monoVar}, ` : ""}'JetBrains Mono', ui-monospace, monospace`;
    }
    const monoFamily = monoFamilyRef.current;
    ctx.font = `10px ${monoFamily}`;

    const axisW = liveAxisW;
    const plotW = w - axisW;
    const top = 16;
    const rsiH = 76;
    const timeH = 22;
    const plotH = height - top - rsiH - timeH - 10;
    const rsiTop = top + plotH + 12;
    const step = plotW / view.length;
    const bw = clamp(step * 0.66, 1.5, 13);
    const X = (i: number) => i * step + step / 2;

    let hi = Math.max(...view.map((c) => c.h));
    let lo = Math.min(...view.map((c) => c.l));
    if (overlays.plan) {
      hi = Math.max(hi, a.plan.tp2, a.plan.stop);
      lo = Math.min(lo, a.plan.tp2, a.plan.stop);
    }
    if (overlays.bb) {
      hi = Math.max(hi, ...a.series.bbUpper.slice(start, end));
      lo = Math.min(lo, ...a.series.bbLower.slice(start, end));
    }
    const pad = (hi - lo) * 0.09 || 1;
    hi += pad;
    lo -= pad;
    const Y = (p: number) => top + (1 - (p - lo) / (hi - lo)) * plotH;
    scaleRef.current = { top, plotH, plotW, lo, hi, axisW, viewLen: view.length };

    // Grid + price axis
    ctx.textBaseline = "middle";
    for (let g = 0; g <= 7; g++) {
      const p = lo + ((hi - lo) * g) / 7;
      const y = Y(p);
      ctx.strokeStyle = GRID;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(plotW, y);
      ctx.stroke();
      ctx.fillStyle = MUT;
      ctx.fillText(fp(p), plotW + 8, y);
    }

    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    view.forEach((c, i) => {
      if (i % Math.max(8, Math.floor(view.length / 7)) !== 0) return;
      ctx.strokeStyle = GRID;
      ctx.beginPath();
      ctx.moveTo(X(i), top);
      ctx.lineTo(X(i), rsiTop + rsiH - 14);
      ctx.stroke();
      const d = new Date(c.t);
      const label =
        a.timeframe === "4h" || a.timeframe === "1h"
          ? `${d.getDate()} ${months[d.getMonth()]}`
          : `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
      ctx.fillStyle = MUT;
      ctx.fillText(label, X(i) - 16, height - 9);
    });

    const line = (pts: [number, number][], color: string, width = 1.3, dash: number[] = []) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath();
      pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      ctx.stroke();
      ctx.setLineDash([]);
    };

    // ---- Right-edge label layout with vertical collision avoidance ----
    // Dashed price lines stay pinned at their exact levels; only badge boxes are
    // nudged vertically (18px pitch, clamped to the pane) with a leader tick back
    // to the true level. Tiny-array sort — runs inside the draw cycle, no state.
    type BadgeItem = {
      yTrue: number;
      priority: number;
      order: number;
      draw: (y: number, nudged: boolean) => void;
    };
    const badgeItems: BadgeItem[] = [];
    const badgeFont = () => {
      ctx.font = `bold 9px ${monoFamily}`;
    };
    const bodyFont = () => {
      ctx.font = `10px ${monoFamily}`;
    };
    const addPlotBadge = (
      p: number,
      color: string,
      label: string,
      dash: number[] = [4, 5],
      alpha = 1,
      priority = 5,
    ) => {
      if (p < lo || p > hi) return;
      const yTrue = Y(p);
      badgeFont();
      const tw = ctx.measureText(label).width + 10;
      bodyFont();
      const order = badgeItems.length;
      badgeItems.push({
        yTrue,
        priority,
        order,
        draw: (y, nudged) => {
          ctx.globalAlpha = alpha;
          line([[0, yTrue], [plotW, yTrue]], color, 1, dash);
          ctx.globalAlpha = 1;
          ctx.fillStyle = color;
          ctx.fillRect(plotW - tw - 2, y - 7.5, tw, 15);
          ctx.fillStyle = "#06080b";
          badgeFont();
          ctx.fillText(label, plotW - tw + 3, y + 0.5);
          bodyFont();
          if (nudged) {
            ctx.fillStyle = color;
            ctx.fillRect(plotW - 4, yTrue - 1.5, 4, 3);
          }
        },
      });
    };
    const flushBadges = () => {
      if (!badgeItems.length) return;
      const minY = top + 9;
      const maxY = top + plotH - 9;
      const GAP = 18;
      const placed = new Map<number, number>();
      // Priority-0 anchors (live price) are pinned first and never move.
      const anchors = badgeItems
        .filter((b) => b.priority === 0)
        .sort((x, y) => x.yTrue - y.yTrue);
      let prevA = -Infinity;
      for (const an of anchors) {
        const y = Math.max(Math.min(Math.max(an.yTrue, minY), maxY), prevA + GAP);
        placed.set(an.order, y);
        prevA = y;
      }
      const anchored = [...anchors].sort((x, y) => x.yTrue - y.yTrue);
      const rest = badgeItems
        .filter((b) => b.priority !== 0)
        .sort((x, y) => x.yTrue - y.yTrue || x.priority - y.priority || x.order - y.order);
      let cursor = minY - GAP;
      let ai = 0;
      for (const item of rest) {
        while (ai < anchored.length && anchored[ai].yTrue <= item.yTrue) {
          cursor = Math.max(cursor, (placed.get(anchored[ai].order) ?? anchored[ai].yTrue) + GAP);
          ai++;
        }
        let y = Math.max(item.yTrue, cursor);
        if (ai < anchored.length) {
          const ay = placed.get(anchored[ai].order) ?? anchored[ai].yTrue;
          y = Math.min(y, ay - GAP);
          if (y < cursor) y = cursor; // anchor wins; accept a rare pinch at pane extremes
        }
        y = Math.min(Math.max(y, minY), maxY);
        placed.set(item.order, y);
        cursor = y + GAP;
      }
      for (const item of badgeItems) {
        const y = placed.get(item.order) ?? item.yTrue;
        item.draw(y, Math.abs(y - item.yTrue) > 1);
      }
    };

    // Bollinger envelope
    if (overlays.bb) {
      ctx.fillStyle = "rgba(180,190,180,.05)";
      ctx.beginPath();
      view.forEach((_, i) => {
        const y = Y(a.series.bbUpper[start + i]);
        if (i === 0) ctx.moveTo(X(i), y);
        else ctx.lineTo(X(i), y);
      });
      [...view].reverse().forEach((_, j) => {
        const i = view.length - 1 - j;
        ctx.lineTo(X(i), Y(a.series.bbLower[start + i]));
      });
      ctx.closePath();
      ctx.fill();
      line(view.map((_, i) => [X(i), Y(a.series.bbUpper[start + i])]), "rgba(190,200,190,.35)", 1);
      line(view.map((_, i) => [X(i), Y(a.series.bbLower[start + i])]), "rgba(190,200,190,.35)", 1);
    }

    // Smart Money Concepts: order blocks + fair value gaps (zones) and BOS / CHoCH structure breaks
    const smcLabels: { text: string; x: number; y: number; color: string; align: CanvasTextAlign }[] = [];
    if (overlays.smc) {
      const smc = computeSMCCached(candles);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, top, plotW, rsiTop - top);
      ctx.clip();
      ctx.font = "600 10px ui-sans-serif, system-ui, sans-serif";
      ctx.textBaseline = "middle";
      for (const z of smc.zones) {
        const yT = Y(z.top), yB = Y(z.bottom);
        const x0 = Math.max(0, X(z.startIdx - start));
        const h = Math.max(2, yB - yT);
        const col = z.dir === "up" ? "46,230,168" : "255,80,101";
        const ob = z.kind === "OB";
        ctx.fillStyle = `rgba(${col},${ob ? 0.13 : 0.07})`;
        ctx.fillRect(x0, yT, plotW - x0, h);
        ctx.strokeStyle = `rgba(${col},${ob ? 0.55 : 0.4})`;
        ctx.lineWidth = 1;
        ctx.setLineDash(ob ? [] : [4, 3]);
        ctx.strokeRect(x0 + 0.5, yT + 0.5, plotW - x0 - 1, h - 1);
        ctx.setLineDash([]);
        smcLabels.push({ text: ob ? (z.dir === "up" ? "Demand OB" : "Supply OB") : "FVG", x: x0 + 6, y: h >= 16 ? yT + h / 2 : yT - 7, color: `rgba(${col},1)`, align: "left" });
      }
      for (const e of smc.events) {
        if (e.breakIdx < start) continue;
        const x1 = Math.max(0, X(e.originIdx - start)), x2 = X(e.breakIdx - start), y = Y(e.level);
        const c = e.kind === "CHoCH" ? "#f0883e" : e.dir === "up" ? UP : DN;
        ctx.strokeStyle = c;
        ctx.globalAlpha = 0.75;
        ctx.lineWidth = 1;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(x1, y);
        ctx.lineTo(x2, y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
        if (x2 - x1 > 34) smcLabels.push({ text: e.kind, x: (x1 + x2) / 2, y: e.dir === "up" ? y - 8 : y + 9, color: c, align: "center" });
      }
      ctx.restore();
    }

    // Trade plan entry zone + risk/reward shading behind candles
    if (overlays.plan) {
      const isBuy = a.plan.side === "LONG";
      const zStart = plotW * 0.55;
      const zW = plotW * 0.45;
      const yEntry = Y(a.plan.entry);
      const yStop = Y(a.plan.stop);
      const yTp2 = Y(a.plan.tp2);
      // Subtle reward/risk projection bands
      ctx.fillStyle = "rgba(46,230,168,.045)";
      ctx.fillRect(zStart, Math.min(yEntry, yTp2), zW, Math.abs(yTp2 - yEntry));
      ctx.fillStyle = "rgba(255,80,101,.05)";
      ctx.fillRect(zStart, Math.min(yEntry, yStop), zW, Math.abs(yStop - yEntry));
      // Entry zone band
      const y1 = Y(a.plan.entryHigh);
      const y2 = Y(a.plan.entryLow);
      ctx.fillStyle = isBuy ? "rgba(46,230,168,.14)" : "rgba(255,80,101,.14)";
      ctx.fillRect(zStart, Math.min(y1, y2), zW, Math.max(4, Math.abs(y2 - y1)));
      ctx.strokeStyle = isBuy ? "rgba(46,230,168,.55)" : "rgba(255,80,101,.55)";
      ctx.setLineDash([2, 3]);
      ctx.strokeRect(zStart, Math.min(y1, y2), zW, Math.max(4, Math.abs(y2 - y1)));
      ctx.setLineDash([]);
    }

    // Volume / proxy activity histogram
    const vmax = Math.max(...view.map((c) => c.v), 1);
    view.forEach((c, i) => {
      const h = (c.v / vmax) * plotH * 0.13;
      ctx.fillStyle = c.c >= c.o ? "rgba(46,230,168,.24)" : "rgba(255,80,101,.24)";
      ctx.fillRect(X(i) - bw / 2, top + plotH - h, bw, h);
      const share = isProxy ? clamp(0.5 + candleClv(c) * 0.5, 0.05, 0.95) : c.v ? c.buy / c.v : 0.5;
      const hb = h * share;
      ctx.fillStyle = c.c >= c.o ? "rgba(46,230,168,.55)" : "rgba(255,80,101,.55)";
      ctx.fillRect(X(i) - bw / 2, top + plotH - hb, bw, hb);
    });

    // Candles or Line chart mode
    if (chartMode === "candles") {
      view.forEach((c, i) => {
        const up = c.c >= c.o;
        ctx.strokeStyle = up ? UP : DN;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(X(i), Y(c.h));
        ctx.lineTo(X(i), Y(c.l));
        ctx.stroke();
        ctx.fillStyle = up ? UP : DN;
        const yO = Y(c.o);
        const yC = Y(c.c);
        ctx.fillRect(X(i) - bw / 2, Math.min(yO, yC), bw, Math.max(1.4, Math.abs(yC - yO)));
      });
    } else {
      const pts: [number, number][] = view.map((c, i) => [X(i), Y(c.c)]);
      const grad = ctx.createLinearGradient(0, top, 0, top + plotH);
      grad.addColorStop(0, "rgba(0, 240, 255, 0.24)");
      grad.addColorStop(1, "rgba(0, 240, 255, 0.0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      ctx.lineTo(pts[pts.length - 1][0], top + plotH);
      ctx.lineTo(pts[0][0], top + plotH);
      ctx.closePath();
      ctx.fill();
      line(pts, "#00f0ff", 1.8);
    }

    // EMAs + VWAP
    if (smcLabels.length) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, top, plotW, rsiTop - top);
      ctx.clip();
      ctx.font = "600 10px ui-sans-serif, system-ui, sans-serif";
      ctx.textBaseline = "middle";
      for (const l of smcLabels) {
        const tw = ctx.measureText(l.text).width;
        const bx = l.align === "center" ? l.x - tw / 2 : l.x;
        ctx.fillStyle = "rgba(11,14,17,0.82)";
        ctx.fillRect(bx - 4, l.y - 7, tw + 8, 14);
        ctx.fillStyle = l.color;
        ctx.textAlign = l.align;
        ctx.fillText(l.text, l.x, l.y);
      }
      ctx.restore();
    }

    if (overlays.ema) {
      line(view.map((_, i) => [X(i), Y(a.series.ema50[start + i])]), "rgba(147, 197, 253, 0.45)", 1.2);
      line(view.map((_, i) => [X(i), Y(a.series.ema21[start + i])]), "#00f0ff", 1.4);
      line(view.map((_, i) => [X(i), Y(a.series.ema9[start + i])]), "#f59e0b", 1.4);
    }
    if (overlays.vwap) line(view.map((_, i) => [X(i), Y(a.series.vwap[start + i])]), "#ffffff", 1.5, [6, 4]);

    // S/R levels (Full adds touch counts; Minimal keeps compact pills)
    if (overlays.levels) {
      const touch = (n: number) => (labelDensity === "full" ? ` · ${n}×` : "");
      a.levels.resistances
        .slice(0, 2)
        .forEach((l, i) => addPlotBadge(l.price, "#ff7285", `R${i + 1}${touch(l.touches)}`, [2, 6], 0.8, 6));
      a.levels.supports
        .slice(0, 2)
        .forEach((l, i) => addPlotBadge(l.price, "#2ee6a8", `S${i + 1}${touch(l.touches)}`, [2, 6], 0.8, 6));
    }

    // Active price alert lines for this symbol
    alerts.forEach((al) => {
      addPlotBadge(al.price, "#fbbf24", labelDensity === "full" ? `ALERT ${fp(al.price)}` : "ALERT", [3, 4], 0.9, 5);
    });

    // Trade plan lines clearly labeled BUY / SELL
    if (overlays.plan) {
      const planWord = a.plan.side === "LONG" ? "BUY" : "SELL";
      const full = labelDensity === "full";
      addPlotBadge(a.plan.entry, "#00f0ff", full ? `${planWord} ENTRY ${fp(a.plan.entry)}` : "ENTRY", [6, 4], 1, 2);
      addPlotBadge(a.plan.stop, "#ff5065", full ? `STOP ${fp(a.plan.stop)}` : "STOP", [6, 4], 1, 1);
      addPlotBadge(a.plan.tp1, "#2ee6a8", full ? "TP1 1R" : "TP1", [6, 4], 0.85, 3);
      addPlotBadge(a.plan.tp2, "#2ee6a8", full ? `TP2 ${a.plan.rr2.toFixed(1)}R` : "TP2", [6, 4], 1, 4);
    }

    // BUY / SELL signal markers directly on candles
    if (overlays.signals) {
      for (const m of signalMarks) {
        if (m.i < start || m.i >= end) continue;
        const local = m.i - start;
        const x = X(local);
        const isBuy = m.side === "BUY";
        const baseY = Y(m.price);
        const arrowY = clamp(isBuy ? baseY + 12 : baseY - 12, top + 14, top + plotH - 14);
        const badgeY = clamp(isBuy ? arrowY + 13 : arrowY - 13, top + 10, top + plotH - 10);
        const color = isBuy ? UP : DN;

        // Directional triangle
        ctx.fillStyle = color;
        ctx.beginPath();
        if (isBuy) {
          ctx.moveTo(x, arrowY - 5);
          ctx.lineTo(x - 4.5, arrowY + 3);
          ctx.lineTo(x + 4.5, arrowY + 3);
        } else {
          ctx.moveTo(x, arrowY + 5);
          ctx.lineTo(x - 4.5, arrowY - 3);
          ctx.lineTo(x + 4.5, arrowY - 3);
        }
        ctx.closePath();
        ctx.fill();

        // Crisp pill label ("BUY" / "SELL" / "BUY A")
        ctx.font = `bold 8.5px ${monoFamily}`;
        const tw = ctx.measureText(m.label).width + 8;
        const bx = clamp(x - tw / 2, 2, plotW - tw - 2);
        ctx.fillStyle = m.isActive ? color : isBuy ? "rgba(10,36,28,0.92)" : "rgba(44,12,18,0.92)";
        ctx.fillRect(bx, badgeY - 7, tw, 14);
        ctx.strokeStyle = color;
        ctx.lineWidth = m.isActive ? 1.4 : 0.9;
        ctx.strokeRect(bx, badgeY - 7, tw, 14);
        ctx.fillStyle = m.isActive ? "#05090a" : color;
        ctx.fillText(m.label, bx + 4, badgeY + 0.5);
        ctx.font = `10px ${monoFamily}`;
      }
    }

    // Live price line + right-axis tag (priority anchor: pinned, visually distinct)
    const price = candles[candles.length - 1].c;
    if (offset === 0 && price > lo && price < hi) {
      const yTrue = Y(price);
      const up = candles[candles.length - 1].c >= candles[candles.length - 1].o;
      const order = badgeItems.length;
      badgeItems.push({
        yTrue,
        priority: 0,
        order,
        draw: (y) => {
          line([[0, yTrue], [plotW, yTrue]], up ? "rgba(46,230,168,.65)" : "rgba(255,80,101,.65)", 1, [3, 4]);
          ctx.fillStyle = up ? UP : DN;
          ctx.fillRect(plotW + 2, y - 10, axisW - 4, 20);
          ctx.strokeStyle = "rgba(255,255,255,0.85)";
          ctx.lineWidth = 1;
          ctx.strokeRect(plotW + 1.5, y - 10.5, axisW - 3, 21);
          ctx.fillStyle = "#07100c";
          ctx.font = `bold 10px ${monoFamily}`;
          ctx.fillText(fp(price), plotW + 7, y + 0.5);
          ctx.font = `10px ${monoFamily}`;
        },
      });
    }

    // Flush all right-edge badges through collision avoidance (single pass).
    flushBadges();

    // Measure tool box (Shift+Drag or Measure mode)
    if (measure) {
      const l1 = measure.i1 - start;
      const l2 = measure.i2 - start;
      const x1 = clamp(X(l1), 0, plotW);
      const x2 = clamp(X(l2), 0, plotW);
      const y1 = clamp(Y(measure.p1), top, top + plotH);
      const y2 = clamp(Y(measure.p2), top, top + plotH);
      const diff = measure.p2 - measure.p1;
      const pct = (diff / Math.max(measure.p1, 1e-9)) * 100;
      const bars = Math.abs(measure.i2 - measure.i1);
      const atrMult = Math.abs(diff) / Math.max(a.ind.atr, 1e-9);
      const units = Math.abs(diff) / Math.max(instMeta.pipSize, 1e-9);
      const posMove = diff >= 0;

      ctx.fillStyle = posMove ? "rgba(46,230,168,0.12)" : "rgba(255,80,101,0.12)";
      ctx.fillRect(Math.min(x1, x2), Math.min(y1, y2), Math.max(2, Math.abs(x2 - x1)), Math.max(2, Math.abs(y2 - y1)));
      ctx.strokeStyle = posMove ? UP : DN;
      ctx.lineWidth = 1.2;
      ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.max(2, Math.abs(x2 - x1)), Math.max(2, Math.abs(y2 - y1)));

      const summary = `${posMove ? "+" : "−"}${fp(Math.abs(diff))} (${posMove ? "+" : "−"}${Math.abs(pct).toFixed(2)}%) · ${units.toFixed(1)} ${instMeta.pipUnit} · ${atrMult.toFixed(1)} ATR · ${bars}b`;
      ctx.font = `bold 9.5px ${monoFamily}`;
      const tw = ctx.measureText(summary).width + 14;
      const tx = clamp((x1 + x2) / 2 - tw / 2, 6, plotW - tw - 6);
      const ty = clamp(Math.min(y1, y2) - 22, top + 28, top + plotH - 22);
      ctx.fillStyle = "rgba(8, 12, 18, 0.94)";
      ctx.fillRect(tx, ty, tw, 18);
      ctx.strokeStyle = posMove ? UP : DN;
      ctx.lineWidth = 1;
      ctx.strokeRect(tx, ty, tw, 18);
      ctx.fillStyle = posMove ? "#7df3cf" : "#ff9aa7";
      ctx.fillText(summary, tx + 7, ty + 9.5);
      ctx.font = `10px ${monoFamily}`;
    }

    // RSI panel
    ctx.strokeStyle = "rgba(255,255,255,.09)";
    ctx.beginPath();
    ctx.moveTo(0, rsiTop - 6);
    ctx.lineTo(w, rsiTop - 6);
    ctx.stroke();
    const rY = (v: number) => rsiTop + (1 - v / 100) * (rsiH - 18);
    ctx.fillStyle = "rgba(255,80,101,.07)";
    ctx.fillRect(0, rY(100), plotW, rY(70) - rY(100));
    ctx.fillStyle = "rgba(46,230,168,.07)";
    ctx.fillRect(0, rY(30), plotW, rY(0) - rY(30));
    [30, 50, 70].forEach((v) => {
      ctx.strokeStyle = GRID;
      ctx.setLineDash([3, 5]);
      ctx.beginPath();
      ctx.moveTo(0, rY(v));
      ctx.lineTo(plotW, rY(v));
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = MUT;
      ctx.fillText(String(v), plotW + 8, rY(v));
    });
    ctx.fillStyle = MUT;
    ctx.fillText("RSI 14", 2, rsiTop + 2);
    line(view.map((_, i) => [X(i), rY(clamp(a.series.rsi[start + i], 1, 99))]), "#00f0ff", 1.4);

    // Interactive full X/Y crosshair with live cursor price badge + time pill
    if (hover !== null && view[hover]) {
      const x = X(hover);
      const yLine = cursorY !== null && cursorY >= top && cursorY <= top + plotH ? cursorY : Y(view[hover].c);
      const cursorPrice = lo + (1 - (yLine - top) / plotH) * (hi - lo);

      ctx.strokeStyle = tool === "alert" ? "rgba(251, 191, 36, 0.55)" : "rgba(0, 240, 255, 0.35)";
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(x, top);
      ctx.lineTo(x, rsiTop + rsiH - 16);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, yLine);
      ctx.lineTo(plotW, yLine);
      ctx.stroke();
      ctx.setLineDash([]);

      // Price dot on candle + RSI dot
      ctx.fillStyle = "#fff";
      ctx.beginPath();
      ctx.arc(x, Y(view[hover].c), 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#00f0ff";
      ctx.beginPath();
      ctx.arc(x, rY(clamp(a.series.rsi[start + hover], 1, 99)), 3, 0, Math.PI * 2);
      ctx.fill();

      // Floating cursor price tag on right price axis
      ctx.fillStyle = tool === "alert" ? "#fbbf24" : "#152232";
      ctx.fillRect(plotW + 2, yLine - 9, axisW - 4, 18);
      ctx.strokeStyle = tool === "alert" ? "#fbbf24" : "rgba(0,240,255,0.6)";
      ctx.lineWidth = 1;
      ctx.strokeRect(plotW + 2, yLine - 9, axisW - 4, 18);
      ctx.fillStyle = tool === "alert" ? "#06080b" : "#e2f5ff";
      ctx.font = `bold 9.5px ${monoFamily}`;
      ctx.fillText(fp(cursorPrice), plotW + 6, yLine + 0.5);

      // Floating timestamp pill on bottom axis
      const dt = new Date(view[hover].t);
      const tLbl = dt.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
      const ttw = ctx.measureText(tLbl).width + 10;
      const tx = clamp(x - ttw / 2, 2, plotW - ttw - 2);
      ctx.fillStyle = "#152232";
      ctx.fillRect(tx, height - 17, ttw, 15);
      ctx.strokeStyle = "rgba(0,240,255,0.45)";
      ctx.strokeRect(tx, height - 17, ttw, 15);
      ctx.fillStyle = "#e2f5ff";
      ctx.fillText(tLbl, tx + 5, height - 9.5);
      ctx.font = `10px ${monoFamily}`;
    }
  });

  const pos = (e: React.PointerEvent | React.MouseEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const { top, plotH, lo, hi, plotW } = scaleRef.current;
    const priceAtY = lo + (1 - clamp((y - top) / Math.max(plotH, 1), 0, 1)) * (hi - lo);
    return { x, y, plotW, priceAtY };
  };

  const hoverDelta = isProxy
    ? Math.round(candleClv(hoverCandle) * 100)
    : hoverCandle.v
    ? Math.round(((hoverCandle.buy / hoverCandle.v) - 0.5) * 200)
    : 0;

  const signalLabel = a.bias === "LONG" ? "BUY" : a.bias === "SHORT" ? "SELL" : "WAIT";
  const signalPillCls =
    a.bias === "LONG"
      ? "border-emerald-400/50 bg-emerald-500/15 text-emerald-300 shadow-[0_0_16px_rgba(46,230,168,0.22)]"
      : a.bias === "SHORT"
      ? "border-rose-400/50 bg-rose-500/15 text-rose-300 shadow-[0_0_16px_rgba(255,80,101,0.22)]"
      : "border-amber-400/35 bg-amber-400/10 text-amber-200";

  return (
    <div ref={wrap} className="relative select-none chart-dark">
      {/* OHLC + Active BUY/SELL Signal HUD */}
      <div className="pointer-events-none absolute left-3 top-2.5 z-10 flex max-w-[66%] flex-wrap items-center gap-x-2.5 gap-y-1">
        <span
          data-testid="chart-signal-badge"
          className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono text-[10px] font-bold tracking-[.1em] backdrop-blur-md ${signalPillCls}`}
        >
          <span>{a.bias === "LONG" ? "▲" : a.bias === "SHORT" ? "▼" : "◆"}</span>
          <span>{signalLabel === "WAIT" ? "WAIT · NO TRADE" : `${signalLabel} SIGNAL`}</span>
          {a.grade !== "—" && <span className="opacity-85">· {a.grade}</span>}
          <span className="tabular-nums opacity-85">· {a.confidence}%</span>
        </span>
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 rounded-lg border border-white/[.08] chart-dark px-2.5 py-1 font-mono text-[10px] tabular-nums text-zinc-400 backdrop-blur-md shadow-md">
          <span className="text-zinc-500">{new Date(hoverCandle.t).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
          <span>O <b className="text-zinc-200">{fp(hoverCandle.o)}</b></span>
          <span>H <b className="text-emerald-400">{fp(hoverCandle.h)}</b></span>
          <span>L <b className="text-red-400">{fp(hoverCandle.l)}</b></span>
          <span>C <b className={hoverCandle.c >= hoverCandle.o ? "text-emerald-400" : "text-red-400"}>{fp(hoverCandle.c)}</b></span>
          <span className="hidden sm:inline">{isProxy ? "Δp" : "Δ"} {hoverDelta > 0 ? "+" : ""}{hoverDelta}%</span>
          <span className="hidden md:inline font-semibold text-cyan-400">RSI {a.series.rsi[hoverGlobal]?.toFixed(0)}</span>
        </div>
      </div>

      {/* Interactive Chart Toolbar */}
      <div style={{ right: liveAxisW + 8 }} className="absolute top-2.5 z-10 flex items-center gap-1">
        <button
          type="button"
          title={chartMode === "candles" ? "Switch to Line chart" : "Switch to Candlesticks"}
          aria-label="Toggle chart style"
          onClick={() => setChartMode((m) => (m === "candles" ? "line" : "candles"))}
          className={`flex h-7 items-center gap-1 rounded-md border px-2 font-mono text-[9.5px] font-bold backdrop-blur transition ${
            chartMode === "line"
              ? "border-cyan-400/50 bg-cyan-500/15 text-cyan-200"
              : "border-white/10 chart-dark text-zinc-300 hover:border-cyan-400/40 hover:text-cyan-200"
          }`}
        >
          <TrendingUp size={11} />
          <span className="hidden sm:inline">{chartMode === "candles" ? "Candles" : "Line"}</span>
        </button>

        <div
          role="group"
          aria-label="Label density: compact pills or full detail"
          title="Label density — Minimal keeps pills compact, Full adds R/R and touch counts"
          className="flex h-7 items-center rounded-md border border-white/10 chart-dark p-0.5 backdrop-blur"
        >
          {(["minimal", "full"] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={labelDensity === m}
              aria-label={m === "minimal" ? "Minimal labels" : "Full labels"}
              onClick={() => setLabelDensity(m)}
              className={`rounded px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase tracking-wider transition ${
                labelDensity === m ? "bg-cyan-500/20 text-cyan-200" : "text-zinc-500 hover:text-zinc-300"
              }`}
            >
              {m === "minimal" ? "Min" : "Full"}
            </button>
          ))}
        </div>

        <button
          type="button"
          title="Measure distance, %, pips/pts & ATR (or hold Shift + drag)"
          aria-label="Toggle measure tool"
          onClick={() => {
            setMeasure(null);
            setTool((t) => (t === "measure" ? "pan" : "measure"));
          }}
          className={`grid h-7 w-7 place-items-center rounded-md border backdrop-blur transition ${
            tool === "measure"
              ? "border-cyan-400/60 bg-cyan-500/20 text-cyan-200"
              : "border-white/10 chart-dark text-zinc-300 hover:border-cyan-400/50 hover:text-cyan-300"
          }`}
        >
          <Ruler size={12} />
        </button>

        {onAddAlert && (
          <button
            type="button"
            title="Click anywhere on chart to arm a price alert (or right-click)"
            aria-label="Toggle click-to-alert mode"
            onClick={() => setTool((t) => (t === "alert" ? "pan" : "alert"))}
            className={`grid h-7 w-7 place-items-center rounded-md border backdrop-blur transition ${
              tool === "alert"
                ? "border-amber-400/60 bg-amber-400/20 text-amber-200"
                : "border-white/10 chart-dark text-zinc-300 hover:border-amber-400/50 hover:text-amber-200"
            }`}
          >
            <Bell size={12} />
          </button>
        )}

        <button
          type="button"
          aria-label="Zoom in"
          onClick={() => setCount((c) => clamp(Math.round(c * 0.72), 24, 260))}
          className="grid h-7 w-7 place-items-center rounded-md border border-white/10 chart-dark text-zinc-300 backdrop-blur transition hover:border-cyan-400/50 hover:text-cyan-300 active:scale-95"
        >
          <Plus size={13} />
        </button>
        <button
          type="button"
          aria-label="Zoom out"
          onClick={() => setCount((c) => clamp(Math.round(c * 1.38), 24, 260))}
          className="grid h-7 w-7 place-items-center rounded-md border border-white/10 chart-dark text-zinc-300 backdrop-blur transition hover:border-cyan-400/50 hover:text-cyan-300 active:scale-95"
        >
          <Minus size={13} />
        </button>
        {(offset > 0 || count !== 96 || measure) && (
          <button
            type="button"
            onClick={() => {
              setOffset(0);
              setCount(96);
              setMeasure(null);
              setTool("pan");
            }}
            className="flex h-7 items-center gap-1 rounded-md border border-cyan-400/40 chart-dark px-2 font-mono text-[10px] font-bold text-cyan-300 backdrop-blur transition hover:bg-cyan-500/10"
          >
            <Scan size={11} /> LIVE
          </button>
        )}
      </div>

      {/* Mode hint banner when Measure or Alert tool is active */}
      {tool !== "pan" && (
        <div className="pointer-events-none absolute left-3 top-12 z-10 flex items-center gap-1.5 rounded-md border border-cyan-400/35 chart-dark px-2 py-0.5 font-mono text-[9.5px] text-cyan-200 backdrop-blur">
          <Crosshair size={10} />
          {tool === "measure" ? "Drag between any two points to measure move · click Live or Esc to clear" : "Click any price level on the chart to arm an alert"}
        </div>
      )}

      <canvas
        ref={canvas}
        style={{ width: w, height }}
        className={`block touch-none ${tool === "alert" ? "cursor-cell" : "cursor-crosshair"}`}
        onContextMenu={(e) => {
          if (!onAddAlert) return;
          e.preventDefault();
          const { y, priceAtY } = pos(e);
          if (y >= scaleRef.current.top && y <= scaleRef.current.top + scaleRef.current.plotH && isFinite(priceAtY) && priceAtY > 0) {
            onAddAlert(Number(priceAtY.toFixed(instMeta.decimals)), `Chart level on ${a.timeframe}`);
          }
        }}
        onDoubleClick={() => {
          setOffset(0);
          setCount(96);
          setMeasure(null);
        }}
        onPointerMove={(e) => {
          // Coalesce mousemove bursts into one state update per frame; skip
          // entirely when neither the hovered bar nor the cursor row changed.
          if (hoverRaf.current !== null) return;
          const { x, y, plotW, priceAtY } = pos(e);
          hoverRaf.current = requestAnimationFrame(() => {
            hoverRaf.current = null;
            setCursorY((prev) => (prev === y ? prev : y));
            const idxLocal = clamp(Math.floor((x / Math.max(plotW, 1)) * view.length), 0, view.length - 1);
            setHover((prev) => (prev === idxLocal ? prev : idxLocal));
            if (measuring.current) {
              setMeasure({ i1: measuring.current.i1, p1: measuring.current.p1, i2: start + idxLocal, p2: priceAtY });
              return;
            }
            if (drag.current) {
              const bars = Math.round((x - drag.current.x) / (plotW / view.length));
              setOffset((prev) => {
                const next = clamp(drag.current!.offset + bars, 0, Math.max(0, candles.length - 24));
                return prev === next ? prev : next;
              });
            }
          });
        }}
        onPointerDown={(e) => {
          if (e.button === 2) return;
          const { x, y, plotW, priceAtY } = pos(e);
          const idxLocal = clamp(Math.floor((x / Math.max(plotW, 1)) * view.length), 0, view.length - 1);
          if (tool === "alert" && onAddAlert) {
            if (y >= scaleRef.current.top && y <= scaleRef.current.top + scaleRef.current.plotH && isFinite(priceAtY) && priceAtY > 0) {
              onAddAlert(Number(priceAtY.toFixed(instMeta.decimals)), `Chart click alert · ${a.timeframe}`);
              setTool("pan");
            }
            return;
          }
          if (tool === "measure" || e.shiftKey) {
            measuring.current = { i1: start + idxLocal, p1: priceAtY };
            setMeasure({ i1: start + idxLocal, p1: priceAtY, i2: start + idxLocal, p2: priceAtY });
            return;
          }
          setMeasure(null);
          drag.current = { x, offset };
        }}
        onPointerUp={() => {
          drag.current = null;
          measuring.current = null;
        }}
        onPointerLeave={() => {
          drag.current = null;
          measuring.current = null;
          if (hoverRaf.current !== null) {
            cancelAnimationFrame(hoverRaf.current);
            hoverRaf.current = null;
          }
          setHover(null);
          setCursorY(null);
        }}
      />
      <p className="pointer-events-none absolute bottom-6 left-3 font-mono text-[9px] uppercase tracking-[.1em] text-zinc-500">
        Wheel zoom · Drag pan · Shift+drag measure · Right-click alert · {isProxy ? "activity core = CLV proxy" : "volume core = taker buys"}
      </p>
    </div>
  );
}

// Memoized: parent re-renders every second (clock) and on each tick; skip
// re-render unless candles, analysis, overlays, alerts, or height change.
export default memo(Chart);
