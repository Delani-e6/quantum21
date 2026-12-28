"use client";

import { useEffect } from "react";

/** Moves the glass highlight with the pointer on the two hero surfaces. CSS variables only; no layout work. */
const HERO = "main .chart-flat, main .preserve-3d.grid > aside:last-child > .tilt-card:first-child";

export default function GlassLight() {
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || !window.matchMedia("(hover: hover)").matches) return;
    let raf = 0;
    const move = (e: PointerEvent) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        document.querySelectorAll<HTMLElement>(HERO).forEach((el) => {
          const r = el.getBoundingClientRect();
          el.style.setProperty("--mx", `${Math.max(-20, Math.min(120, ((e.clientX - r.left) / r.width) * 100))}%`);
          el.style.setProperty("--my", `${Math.max(-20, Math.min(120, ((e.clientY - r.top) / r.height) * 100))}%`);
        });
      });
    };
    window.addEventListener("pointermove", move, { passive: true });
    return () => { cancelAnimationFrame(raf); window.removeEventListener("pointermove", move); };
  }, []);
  return null;
}
