"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Immersive landing: a depth-projected 3D lattice (pure canvas, no dependencies) that follows the
 * pointer and dives toward the camera as you enter. It sits above the app, which keeps loading
 * underneath, so entering is instant. Shown once per browser session.
 */
const SEEN = "talon-landing-seen";

type P = { x: number; y: number; z: number; hot: boolean; n: number[] };

function buildLattice(count: number): P[] {
  const pts: P[] = [];
  const ga = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i++) {
    const y = 1 - (i / (count - 1)) * 2;
    const r = Math.sqrt(1 - y * y);
    const t = ga * i;
    const wob = 1 + 0.08 * Math.sin(i * 1.7);
    pts.push({ x: Math.cos(t) * r * wob, y: y * wob, z: Math.sin(t) * r * wob, hot: i % 17 === 0, n: [] });
  }
  pts.forEach((p, i) => {
    const d = pts.map((q, j) => ({ j, d: (p.x - q.x) ** 2 + (p.y - q.y) ** 2 + (p.z - q.z) ** 2 })).filter((o) => o.j !== i).sort((a, b) => a.d - b.d);
    p.n = d.slice(0, 2).map((o) => o.j);
  });
  return pts;
}

function Scene({ diving }: { diving: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const divingRef = useRef(diving);
  divingRef.current = diving;

  useEffect(() => {
    const cv = ref.current;
    const ctx = cv?.getContext("2d");
    if (!cv || !ctx) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const pts = buildLattice(window.innerWidth < 640 ? 150 : 260);
    let w = 0, h = 0, raf = 0, rx = 0.25, ry = 0, tx = 0, ty = 0, dive = 0;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const resize = () => { w = cv.clientWidth; h = cv.clientHeight; cv.width = w * dpr; cv.height = h * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); };
    const move = (e: PointerEvent) => { tx = (e.clientY / h - 0.5) * 0.6; ty = (e.clientX / w - 0.5) * 0.9; };
    resize();
    window.addEventListener("resize", resize);
    window.addEventListener("pointermove", move, { passive: true });

    const frame = (t: number) => {
      rx += (0.25 + tx - rx) * 0.04;
      ry += ((reduce ? 0.6 : t * 0.00012) + ty - ry) * (reduce ? 1 : 0.05);
      dive += ((divingRef.current ? 1 : 0) - dive) * 0.06;
      ctx.clearRect(0, 0, w, h);
      const R = Math.min(w, h) * (w < 640 ? 0.3 : 0.3) * (1 + dive * 2.4);
      const cx = w * (w < 900 ? 0.5 : 0.68), cy = h * (w < 900 ? 0.25 : 0.5);
      const cosX = Math.cos(rx), sinX = Math.sin(rx), cosY = Math.cos(ry), sinY = Math.sin(ry);
      const pr = pts.map((p) => {
        const x1 = p.x * cosY - p.z * sinY, z1 = p.x * sinY + p.z * cosY;
        const y2 = p.y * cosX - z1 * sinX, z2 = p.y * sinX + z1 * cosX;
        const s = 2.6 / (2.6 + z2);
        return { x: cx + x1 * R * s, y: cy + y2 * R * s, z: z2, s, hot: p.hot };
      });
      ctx.lineWidth = 1;
      pts.forEach((p, i) => p.n.forEach((j) => {
        const a = pr[i], b = pr[j];
        const depth = ((a.z + b.z) / 2 + 1.2) / 2.4;
        ctx.strokeStyle = `rgba(234,236,239,${0.03 + 0.1 * (1 - depth)})`;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      }));
      pr.forEach((q) => {
        const depth = (q.z + 1.2) / 2.4;
        const a = 0.18 + 0.82 * (1 - depth);
        ctx.fillStyle = q.hot ? `rgba(252,213,53,${a})` : `rgba(234,236,239,${a * 0.75})`;
        ctx.beginPath(); ctx.arc(q.x, q.y, (q.hot ? 2.6 : 1.5) * q.s * (1 + dive), 0, Math.PI * 2); ctx.fill();
      });
      if (!reduce) raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => { cancelAnimationFrame(raf); window.removeEventListener("resize", resize); window.removeEventListener("pointermove", move); };
  }, []);

  return <canvas ref={ref} className="landing-canvas" aria-hidden="true" />;
}

function Tilt({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const onMove = (e: React.PointerEvent) => {
    const el = ref.current; if (!el) return;
    const r = el.getBoundingClientRect();
    el.style.transform = `perspective(900px) rotateY(${((e.clientX - r.left) / r.width - 0.5) * 12}deg) rotateX(${(0.5 - (e.clientY - r.top) / r.height) * 12}deg) translateZ(8px)`;
  };
  return <div ref={ref} onPointerMove={onMove} onPointerLeave={() => { if (ref.current) ref.current.style.transform = ""; }} className={`landing-tilt ${className}`}>{children}</div>;
}

const PILLARS = [
  { k: "01", t: "Reads", d: "Seven engines score trend, structure, momentum, volume flow and location, then agree on one plain-English verdict with a graded plan." },
  { k: "02", t: "Proves", d: "Every grade is replayed walk-forward on real candles. You see its tested hit rate and average R, with the sample size beside it." },
  { k: "03", t: "Protects", d: "A risk guard sizes the trade, flags double bets, and warns you when you are about to repeat a habit that has cost you money." },
];

export default function Landing() {
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let seen = false;
    try { seen = sessionStorage.getItem(SEEN) === "1"; } catch { /* private mode: show it */ }
    if (!seen) setOpen(true);
  }, []);

  useEffect(() => {
    if (!open) return;
    document.documentElement.style.overflow = "hidden";
    const io = new IntersectionObserver((es) => es.forEach((e) => e.isIntersecting && e.target.classList.add("in")), { root: root.current, threshold: 0.2 });
    root.current?.querySelectorAll(".landing-reveal").forEach((el) => io.observe(el));
    return () => { io.disconnect(); document.documentElement.style.overflow = ""; };
  }, [open]);

  const enter = useCallback(() => {
    setLeaving(true);
    try { sessionStorage.setItem(SEEN, "1"); } catch { /* ignore */ }
    window.setTimeout(() => setOpen(false), 900);
  }, []);

  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Enter" || e.key === "Escape") enter(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open, enter]);

  if (!open) return null;
  return (
    <div
      ref={root}
      className={`landing ${leaving ? "landing-leaving" : ""}`}
      role="dialog"
      aria-label="Welcome to TALON"
      onScroll={(e) => {
        const el = e.currentTarget;
        el.style.setProperty("--fade", String(Math.max(0.18, 1 - el.scrollTop / (el.clientHeight * 0.85))));
      }}
    >
      <Scene diving={leaving} />
      <section className="landing-hero">
        <div className="landing-top">
          <span className="landing-mark">T</span>
          <span className="landing-word">TALON</span>
          <button type="button" onClick={enter} className="landing-ghost">Skip</button>
        </div>
        <div className="landing-copy">
          <p className="landing-eyebrow landing-reveal in" style={{ transitionDelay: "100ms" }}>AI scalper intelligence</p>
          <h1 className="landing-title landing-reveal in" style={{ transitionDelay: "220ms" }}>See the trade<br />before it <em>moves.</em></h1>
          <p className="landing-sub landing-reveal in" style={{ transitionDelay: "380ms" }}>One calm screen for scalpers. Seven engines read the market, prove their own grades, and guard your risk, on live data.</p>
          <div className="landing-cta landing-reveal in" style={{ transitionDelay: "540ms" }}>
            <button type="button" onClick={enter} className="landing-btn">Enter the desk <span aria-hidden="true">→</span></button>
            <span className="landing-hint">or press Enter</span>
          </div>
        </div>
        <div className="landing-scroll" aria-hidden="true"><span /></div>
      </section>
      <section className="landing-section">
        <p className="landing-eyebrow landing-reveal">How it thinks</p>
        <h2 className="landing-h2 landing-reveal">Fewer signals. Better ones.</h2>
        <div className="landing-grid">
          {PILLARS.map((p, i) => (
            <Tilt key={p.k} className="landing-reveal"><article className="landing-card" style={{ transitionDelay: `${i * 90}ms` }}>
              <span className="landing-k">{p.k}</span><h3>{p.t}</h3><p>{p.d}</p>
            </article></Tilt>
          ))}
        </div>
      </section>
      <section className="landing-section landing-final">
        <h2 className="landing-h2 landing-reveal">Quiet screens.<br /><em>Clear decisions.</em></h2>
        <button type="button" onClick={enter} className="landing-btn landing-reveal">Enter the desk <span aria-hidden="true">→</span></button>
        <p className="landing-fine landing-reveal">Trading is risky and TALON is a decision aid, not financial advice.</p>
      </section>
    </div>
  );
}
