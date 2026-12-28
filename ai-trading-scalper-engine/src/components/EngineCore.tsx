"use client";

import { useEffect, useRef, useState } from "react";
import { clamp } from "@/lib/engine";

export type EngineNode = { key: string; name: string; score: number; weight: number };

/* ---------------------------------------------------------------------------
   EngineCore — a lightweight canvas wireframe icosahedron that visualises the
   seven confluence engines at a glance. Pure presentation: it derives colour,
   spin speed and node sizes from the analysis it is handed and never touches
   any trading state. GPU-friendly 2D canvas at device-pixel resolution.

   • Colour-shifts by bias (emerald LONG · coral SHORT · cyan/slate NO TRADE)
   • Spins faster in high ATR volatility, breathes gently when volatility is dead
   • Drag to rotate; hover a node to inspect the engine behind it
--------------------------------------------------------------------------- */
const PHI = (1 + Math.sqrt(5)) / 2;

const RAW_VERTS: [number, number, number][] = [
  [0, 1, PHI], [0, -1, PHI], [0, 1, -PHI], [0, -1, -PHI],
  [1, PHI, 0], [-1, PHI, 0], [1, -PHI, 0], [-1, -PHI, 0],
  [PHI, 0, 1], [-PHI, 0, 1], [PHI, 0, -1], [-PHI, 0, -1],
];
const R = Math.hypot(1, PHI);
const VERTS: [number, number, number][] = RAW_VERTS.map(([x, y, z]) => [x / R, y / R, z / R]);
const EDGES: [number, number][] = [];
for (let i = 0; i < VERTS.length; i++) {
  for (let j = i + 1; j < VERTS.length; j++) {
    const d = Math.hypot(VERTS[i][0] - VERTS[j][0], VERTS[i][1] - VERTS[j][1], VERTS[i][2] - VERTS[j][2]);
    if (d < 1.2) EDGES.push([i, j]);
  }
}
// The 7 engines are pinned to 7 evenly-spread vertices of the icosahedron.
const NODE_VERTEX = [0, 3, 5, 6, 8, 10, 11];

type CorePalette = { primary: string; secondary: string; glow: string; rgb: [number, number, number] };

function paletteFor(bias: string): CorePalette {
  if (bias === "LONG") return { primary: "#2ee6a8", secondary: "#7df3cf", glow: "rgba(46,230,168,", rgb: [46, 230, 168] };
  if (bias === "SHORT") return { primary: "#ff5065", secondary: "#ff8f9c", glow: "rgba(255,80,101,", rgb: [255, 80, 101] };
  return { primary: "#38bdf8", secondary: "#a5e4ff", glow: "rgba(56,189,248,", rgb: [56, 189, 248] };
}

export default function EngineCore({
  engines,
  bias,
  score,
  atrPct,
  height = 188,
}: {
  engines: EngineNode[];
  bias: string;
  score: number;
  atrPct: number;
  height?: number;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dataRef = useRef({ engines, bias, score, atrPct });
  const rotRef = useRef({ x: -0.34, y: 0.55 });
  const velRef = useRef({ x: 0, y: 0 });
  const dragRef = useRef<{ x: number; y: number; rx: number; ry: number } | null>(null);
  const hoverRef = useRef<number | null>(null);
  const [hovered, setHovered] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const sizeRef = useRef({ w: 260, h: height });
  const reduceRef = useRef(false);
  const drawRef = useRef<(() => void) | null>(null);
  const [reduceMotion, setReduceMotion] = useState(false);

  useEffect(() => {
    dataRef.current = { engines, bias, score, atrPct };
  }, [engines, bias, score, atrPct]);

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => {
      reduceRef.current = mq.matches;
      setReduceMotion(mq.matches);
    };
    sync();
    mq.addEventListener?.("change", sync);
    return () => mq.removeEventListener?.("change", sync);
  }, []);

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let raf = 0;
    let t = 0;
    let last = performance.now();

    const resize = () => {
      const rect = wrap.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(180, Math.round(rect.width));
      const h = height;
      sizeRef.current = { w, h };
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);

    const draw = () => {
      const { w, h } = sizeRef.current;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const { engines: eng, bias: biasNow, score: scoreNow, atrPct: atrNow } = dataRef.current;
      const pal = paletteFor(biasNow);
      const cx = w / 2;
      const cy = h / 2;
      const radius = Math.min(w, h) * 0.3;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const rot = rotRef.current;
      const cosY = Math.cos(rot.y), sinY = Math.sin(rot.y);
      const cosX = Math.cos(rot.x), sinX = Math.sin(rot.x);
      const project = (v: [number, number, number]) => {
        const x1 = v[0] * cosY - v[2] * sinY;
        const z1 = v[0] * sinY + v[2] * cosY;
        const y1 = v[1] * cosX - z1 * sinX;
        const z2 = v[1] * sinX + z1 * cosX;
        const persp = 3.1 / (3.1 + z2);
        return { x: cx + x1 * radius * persp, y: cy + y1 * radius * persp, z: z2, scale: persp };
      };
      const pts = VERTS.map(project);

      // Core glow — breathes in low volatility, pulses with bias intensity
      const intensity = clamp(Math.abs(scoreNow) / 100, 0.25, 1);
      const breathing = reduceRef.current ? 1 : 1 + Math.sin(t * 1.15) * (atrNow < 0.22 ? 0.14 : 0.05);
      const glowR = radius * (1.65 + intensity * 0.35) * breathing;
      const glow = ctx.createRadialGradient(cx, cy, radius * 0.1, cx, cy, glowR);
      glow.addColorStop(0, `${pal.glow}${0.3 + intensity * 0.16})`);
      glow.addColorStop(0.5, `${pal.glow}0.07)`);
      glow.addColorStop(1, `${pal.glow}0)`);
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, w, h);

      // Wireframe edges — depth sorted by average z for a clean front/back read
      const ordered = [...EDGES].sort((a, b) => pts[a[0]].z + pts[a[1]].z - (pts[b[0]].z + pts[b[1]].z));
      for (const [a, b] of ordered) {
        const pa = pts[a], pb = pts[b];
        const depth = clamp((1 - (pa.z + pb.z) / 2) / 2, 0, 1); // 1 = front
        ctx.strokeStyle = `${pal.glow}${(0.1 + depth * 0.42).toFixed(3)})`;
        ctx.lineWidth = 0.7 + depth * 0.9;
        ctx.beginPath();
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
        ctx.stroke();
      }

      // Engine nodes
      eng.slice(0, 7).forEach((e, i) => {
        const p = pts[NODE_VERTEX[i] % pts.length];
        const signed = clamp(e.score / 100, -1, 1);
        const rNode = (2.4 + Math.abs(signed) * 3.6 + (e.weight / 100) * 2.4) * (0.85 + p.scale * 0.25);
        const isHover = hoverRef.current === i;
        const strong = e.score > 10 ? "#2ee6a8" : e.score < -10 ? "#ff5065" : "#94a3b8";
        ctx.beginPath();
        ctx.arc(p.x, p.y, isHover ? rNode * 1.5 : rNode, 0, Math.PI * 2);
        ctx.fillStyle = isHover ? "#ffffff" : strong;
        ctx.globalAlpha = clamp(0.35 + (p.z + 1) * 0.35, 0.3, 1);
        ctx.fill();
        ctx.globalAlpha = 1;
        if (isHover || Math.abs(signed) > 0.55) {
          ctx.strokeStyle = `${pal.glow}0.5)`;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(p.x, p.y, rNode + 4.5, 0, Math.PI * 2);
          ctx.stroke();
        }
        if (isHover) {
          ctx.font = "700 9px 'JetBrains Mono', ui-monospace, monospace";
          ctx.textBaseline = "middle";
          const label = `${e.name.toUpperCase()} ${e.score > 0 ? "+" : ""}${Math.round(e.score)}`;
          const tw = ctx.measureText(label).width;
          const lx = clamp(p.x - tw / 2, 4, w - tw - 4);
          const ly = p.y > cy ? p.y + 16 : p.y - 16;
          ctx.fillStyle = "rgba(6,10,14,0.92)";
          ctx.fillRect(lx - 4, ly - 8, tw + 8, 16);
          ctx.strokeStyle = `${pal.glow}0.45)`;
          ctx.lineWidth = 1;
          ctx.strokeRect(lx - 4, ly - 8, tw + 8, 16);
          ctx.fillStyle = "#e6eef7";
          ctx.fillText(label, lx, ly + 0.5);
        }
      });

      // Orbit ring accent
      ctx.strokeStyle = `${pal.glow}${(0.14 + intensity * 0.1).toFixed(3)})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.ellipse(cx, cy, radius * 1.42, radius * 0.42, rot.y * 0.5, 0, Math.PI * 2);
      ctx.stroke();
    };

    const loop = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000 || 0.016);
      last = now;
      const { atrPct: atrNow } = dataRef.current;
      const rot = rotRef.current;
      const vel = velRef.current;
      if (!dragRef.current) {
        // Base spin + volatility boost; brisk in high ATR, gentle otherwise.
        const boost = 0.55 + clamp(atrNow / 0.55, 0, 2.4);
        const baseSpeed = reduceRef.current ? 0 : 0.34 * boost;
        rot.y += baseSpeed * dt + vel.y * dt;
        rot.x += vel.x * dt;
        rot.x += (reduceRef.current ? 0 : Math.sin(t * 0.42) * 0.0006);
        vel.y *= 0.92;
        vel.x *= 0.92;
        rot.x = clamp(rot.x, -1.15, 1.15);
      }
      t += dt;
      draw();
      raf = requestAnimationFrame(loop);
    };

    drawRef.current = draw;
    if (reduceRef.current) {
      draw();
    } else {
      raf = requestAnimationFrame(loop);
    }

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      if (drawRef.current === draw) drawRef.current = null;
    };
  }, [height, reduceMotion]);

  // Reduced motion: repaint a single static frame whenever the analysis changes.
  useEffect(() => {
    if (!reduceRef.current) return;
    drawRef.current?.();
  }, [engines, bias, score, atrPct, reduceMotion]);

  const hitTest = (clientX: number, clientY: number): number | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const r = canvas.getBoundingClientRect();
    const x = clientX - r.left;
    const y = clientY - r.top;
    const { w, h } = sizeRef.current;
    const cx = w / 2, cy = h / 2;
    const radius = Math.min(w, h) * 0.3;
    const rot = rotRef.current;
    const cosY = Math.cos(rot.y), sinY = Math.sin(rot.y);
    const cosX = Math.cos(rot.x), sinX = Math.sin(rot.x);
    let best: { i: number; d: number } | null = null;
    dataRef.current.engines.slice(0, 7).forEach((_, i) => {
      const v = VERTS[NODE_VERTEX[i] % VERTS.length];
      const x1 = v[0] * cosY - v[2] * sinY;
      const z1 = v[0] * sinY + v[2] * cosY;
      const y1 = v[1] * cosX - z1 * sinX;
      const z2 = v[1] * sinX + z1 * cosX;
      const persp = 3.1 / (3.1 + z2);
      const px = cx + x1 * radius * persp;
      const py = cy + y1 * radius * persp;
      const d = Math.hypot(px - x, py - y);
      if (d < 16 && (!best || d < best.d)) best = { i, d };
    });
    return best ? (best as { i: number; d: number }).i : null;
  };

  const info = hovered !== null ? engines[hovered] : null;

  return (
    <div className="select-none">
      <div ref={wrapRef} className="relative" style={{ height }}>
        <canvas
          ref={canvasRef}
          className={`block h-full w-full touch-none ${dragging ? "cursor-grabbing" : "cursor-grab"}`}
          role="img"
          aria-label={`3D engine core: ${engines.length} engines, weighted score ${score}, bias ${bias}`}
          onPointerDown={(e) => {
            (e.currentTarget as HTMLCanvasElement).setPointerCapture?.(e.pointerId);
            dragRef.current = { x: e.clientX, y: e.clientY, rx: rotRef.current.x, ry: rotRef.current.y };
            setDragging(true);
          }}
          onPointerMove={(e) => {
            const d = dragRef.current;
            if (d) {
              const dx = e.clientX - d.x;
              const dy = e.clientY - d.y;
              rotRef.current.y = d.ry + dx * 0.011;
              rotRef.current.x = clamp(d.rx - dy * 0.009, -1.15, 1.15);
              velRef.current.y = dx * 0.0006;
              velRef.current.x = -dy * 0.0004;
              return;
            }
            const hit = hitTest(e.clientX, e.clientY);
            if (hit !== hoverRef.current) {
              hoverRef.current = hit;
              setHovered(hit);
            }
          }}
          onPointerUp={() => {
            dragRef.current = null;
            setDragging(false);
          }}
          onPointerCancel={() => {
            dragRef.current = null;
            setDragging(false);
          }}
          onPointerLeave={() => {
            dragRef.current = null;
            setDragging(false);
            if (hoverRef.current !== null) {
              hoverRef.current = null;
              setHovered(null);
            }
          }}
        />
      </div>
      <div className="mt-1.5 flex min-h-[30px] items-center justify-between gap-2 rounded-lg border border-white/[.06] glass px-2.5 py-1.5">
        {info ? (
          <>
            <span className="font-mono text-[9px] font-bold uppercase tracking-[.14em] text-cyan-300">{info.name}</span>
            <span className={`font-mono text-[11px] font-bold tabular-nums ${info.score > 10 ? "text-emerald-400" : info.score < -10 ? "text-rose-400" : "text-zinc-400"}`}>
              {info.score > 0 ? "+" : ""}
              {Math.round(info.score)} · {info.weight}%
            </span>
          </>
        ) : (
          <>
            <span className="font-mono text-[9px] uppercase tracking-[.14em] text-zinc-500">7-engine core · drag to rotate</span>
            <span className="font-mono text-[9px] tabular-nums text-zinc-500">{reduceMotion ? "motion off" : "hover nodes"}</span>
          </>
        )}
      </div>
    </div>
  );
}
