"use client";

import { useEffect, useRef, useState } from "react";

type Tone = { primary: string; glow: string; rgb: string };

function toneFor(bias: string | null): Tone {
  if (bias === "LONG") return { primary: "#2ee6a8", glow: "46, 230, 168", rgb: "46,230,168" };
  if (bias === "SHORT") return { primary: "#ff5065", glow: "255, 80, 101", rgb: "255,80,101" };
  return { primary: "#38bdf8", glow: "56, 189, 248", rgb: "56,189,248" };
}

function atrMultiplier(atrPct: number | null | undefined): number {
  if (typeof atrPct !== "number" || !isFinite(atrPct)) return 1;
  return 0.6 + Math.min(1.4, Math.max(0, atrPct / 0.35));
}

const PHI = (1 + Math.sqrt(5)) / 2;
const RAW_VERTS: [number, number, number][] = [
  [0, 1, PHI], [0, -1, PHI], [0, 1, -PHI], [0, -1, -PHI],
  [1, PHI, 0], [-1, PHI, 0], [1, -PHI, 0], [-1, -PHI, 0],
  [PHI, 0, 1], [-PHI, 0, 1], [PHI, 0, -1], [-PHI, 0, -1],
];
const NORM = Math.hypot(1, PHI);
const VERTS: [number, number, number][] = RAW_VERTS.map(([x, y, z]) => [x / NORM, y / NORM, z / NORM]);
const EDGES: [number, number][] = [];
for (let i = 0; i < VERTS.length; i++) {
  for (let j = i + 1; j < VERTS.length; j++) {
    const dx = VERTS[i][0] - VERTS[j][0];
    const dy = VERTS[i][1] - VERTS[j][1];
    const dz = VERTS[i][2] - VERTS[j][2];
    if (Math.hypot(dx, dy, dz) < 1.2) EDGES.push([i, j]);
  }
}

export type EngineCore3DProps = {
  bias?: string | null;
  atrPct?: number | null;
  intensity?: number | null;
};

/**
 * Ambient 3D Background Engine — a recessed architectural wireframe/node core
 * rendered behind every panel. Purely presentational and non-interactive:
 * GPU-composited canvas + parallax CSS variables only, auto-disabled for
 * prefers-reduced-motion, small/touch viewports, or when toggled off.
 */
export default function EngineCore3D({ bias = null, atrPct = null, intensity = null }: EngineCore3DProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef({ bias, atrPct, intensity });
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    stateRef.current = { bias, atrPct, intensity };
  }, [bias, atrPct, intensity]);

  // Honour user preference + motion + viewport capability.
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mqReduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    const mqTouch = window.matchMedia("(hover: none), (pointer: coarse), (max-width: 767px)");
    const sync = () => {
      let pref = true;
      try {
        const raw = localStorage.getItem("talon-ambient-3d-bg");
        pref = raw === null ? true : raw !== "0";
      } catch {
        pref = true;
      }
      setEnabled(pref && !mqReduce.matches && !mqTouch.matches);
    };
    sync();
    const onToggle = (ev: Event) => {
      const d = (ev as CustomEvent<{ enabled?: boolean }>).detail;
      if (d && typeof d.enabled === "boolean") setEnabled(d.enabled && !mqReduce.matches && !mqTouch.matches);
    };
    mqReduce.addEventListener?.("change", sync);
    mqTouch.addEventListener?.("change", sync);
    window.addEventListener("talon:ambient3d", onToggle);
    window.addEventListener("focus", sync);
    return () => {
      mqReduce.removeEventListener?.("change", sync);
      mqTouch.removeEventListener?.("change", sync);
      window.removeEventListener("talon:ambient3d", onToggle);
      window.removeEventListener("focus", sync);
    };
  }, []);

  // Cursor parallax — two CSS custom properties, GPU transform only.
  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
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
  }, [enabled]);

  // Renderer
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || !enabled) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;

    let raf = 0;
    let t = 0;
    let last = performance.now();
    let acc = 0;
    const rot = { x: -0.32, y: 0.5 };
    let view = { w: Math.max(200, Math.round(window.innerWidth)), h: Math.max(200, Math.round(window.innerHeight)), dpr: 1 };

    // Resize only on viewport changes — never per frame (getBoundingClientRect
    // + canvas realloc every frame stalls the compositor).
    const resize = () => {
      const dpr = Math.min(1.25, window.devicePixelRatio || 1);
      const w = Math.max(200, Math.round(window.innerWidth));
      const h = Math.max(200, Math.round(window.innerHeight));
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
        cv.width = Math.round(w * dpr);
        cv.height = Math.round(h * dpr);
      }
      view = { w, h, dpr };
    };
    resize();
    window.addEventListener("resize", resize);

    const project = (cx: number, cy: number, scale: number, v: [number, number, number]) => {
      const cosY = Math.cos(rot.y), sinY = Math.sin(rot.y);
      const cosX = Math.cos(rot.x), sinX = Math.sin(rot.x);
      const x1 = v[0] * cosY - v[2] * sinY;
      const z1 = v[0] * sinY + v[2] * cosY;
      const y1 = v[1] * cosX - z1 * sinX;
      const z2 = v[1] * sinX + z1 * cosX;
      const persp = 2.8 / (2.8 + z2);
      return { x: cx + x1 * scale * persp, y: cy + y1 * scale * persp, z: z2, s: persp };
    };

    const draw = (dt: number) => {
      const { w, h, dpr } = view;
      const cx = w / 2;
      const cy = h * 0.42;
      const scale = Math.min(w, h) * 0.42;
      const tone = toneFor(stateRef.current.bias);
      const boost = atrMultiplier(stateRef.current.atrPct ?? stateRef.current.intensity ?? 1);

      // Structural rotation cadence
      rot.y += dt * 0.055 * boost;
      rot.x += dt * 0.018 * Math.sin(t * 0.35);

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      // Concentric architectural rings in 3D perspective
      for (let ring = 0; ring < 3; ring++) {
        const r = 0.86 + ring * 0.17;
        const tiltX = 0.62 + ring * 0.32;
        const spinY = rot.y * (0.55 + ring * 0.32) + ring * 0.8;
        const pts: { x: number; y: number; z: number }[] = [];
        for (let s = 0; s < 64; s++) {
          const th = (s / 64) * Math.PI * 2;
          const vx = Math.cos(th) * r;
          const vz = Math.sin(th) * r;
          const cosX = Math.cos(tiltX), sinX = Math.sin(tiltX);
          const y1 = 0 * cosX - vz * sinX;
          const z1 = 0 * sinX + vz * cosX;
          const cosY = Math.cos(spinY), sinY = Math.sin(spinY);
          const x1 = vx * cosY - z1 * sinY;
          const z2 = vx * sinY + z1 * cosY;
          pts.push(project(cx, cy, scale, [x1, y1, z2]));
        }
        ctx.beginPath();
        pts.forEach((p, i) => {
          if (i === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        });
        ctx.closePath();
        ctx.strokeStyle = `rgba(${tone.rgb}, 0.13)`;
        ctx.lineWidth = 1.1;
        ctx.stroke();
      }

      // Icosahedron node core
      const projV = VERTS.map((v) => project(cx, cy, scale * 0.72, v));
      const edgeOrder = [...EDGES].sort((a, b) => projV[a[0]].z + projV[a[1]].z - (projV[b[0]].z + projV[b[1]].z));
      for (const [i, j] of edgeOrder) {
        const p1 = projV[i], p2 = projV[j];
        const depth = Math.max(0, Math.min(1, 1 - (p1.z + p2.z) / 2 / 1.2));
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.strokeStyle = `rgba(${tone.rgb}, ${0.12 + depth * 0.36})`;
        ctx.lineWidth = 1.2 + depth * 1.3;
        ctx.stroke();
      }
      for (const p of projV) {
        const depth = Math.max(0, Math.min(1, 1 - p.z / 1.2));
        ctx.beginPath();
        ctx.arc(p.x, p.y, 2.1 + depth * 3.1, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${tone.rgb}, ${0.34 + depth * 0.58})`;
        ctx.fill();
      }

      // Soft inner rim glow (restrained, always behind panels)
      const glow = ctx.createRadialGradient(cx, cy, scale * 0.06, cx, cy, scale * 1.65);
      glow.addColorStop(0, `rgba(${tone.glow}, 0.1)`);
      glow.addColorStop(0.45, `rgba(${tone.glow}, 0.035)`);
      glow.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, w, h);
    };

    const onVis = () => {
      last = performance.now();
    };
    document.addEventListener("visibilitychange", onVis);
    const loop = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000 || 0.016);
      last = now;
      // Background decor renders at ~30fps and sleeps while the tab is hidden.
      acc += dt;
      if (!document.hidden && acc >= 1 / 30) {
        t += acc;
        draw(acc);
        acc = 0;
      } else if (document.hidden) {
        acc = 0;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("resize", resize);
    };
  }, [enabled]);

  return (
    <div
      className={`ambient-engine ${enabled ? "" : "ambient-engine--off"}`}
      aria-hidden
      data-enabled={enabled ? "1" : "0"}
    >
      <canvas ref={canvasRef} />
      <div className="ambient-engine-vignette" />
    </div>
  );
}
