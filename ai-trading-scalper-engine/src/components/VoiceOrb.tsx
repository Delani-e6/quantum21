"use client";

import type { ReactNode } from "react";

export type OrbPhase = "idle" | "listening" | "thinking" | "speaking";

const PHASE_COLOR: Record<OrbPhase, string> = {
  idle: "#22d3ee",
  listening: "#38bdf8",
  thinking: "#fbbf24",
  speaking: "#2ee6a8",
};

const PHASE_RING_STYLE: Record<OrbPhase, string> = {
  idle: "opacity-30",
  listening: "voice-ring opacity-90",
  thinking: "animate-pulse opacity-75",
  speaking: "voice-ring opacity-85",
};

/* ---------------------------------------------------------------------------
   VoiceOrb — compact CSS-3D multi-ring F.R.I.D.A.Y. sphere for TALON Voice.
   Purely presentational: three counter-rotating gimbal rings, state halo, and
   phase-reactive colour/speed driven by [data-phase] in globals.css.
--------------------------------------------------------------------------- */
export default function VoiceOrb({
  phase,
  size = 34,
  className = "",
  children,
}: {
  phase: OrbPhase;
  size?: number;
  className?: string;
  children?: ReactNode;
}) {
  const color = PHASE_COLOR[phase];
  const coreScale = phase === "listening" ? 0.58 : phase === "speaking" ? 0.52 : phase === "thinking" ? 0.48 : 0.4;

  return (
    <span
      className={`orb-scene relative inline-grid shrink-0 place-items-center ${className}`}
      data-phase={phase}
      style={{ width: size, height: size, color }}
      aria-hidden
    >
      {/* Reactive outer state halo */}
      <span
        className={`pointer-events-none absolute inset-[-2px] rounded-full border ${PHASE_RING_STYLE[phase]}`}
        style={{ borderColor: `${color}88` }}
      />
      {/* Ambient core glow */}
      <span
        className={`pointer-events-none absolute rounded-full ${phase === "idle" ? "orb-breathe" : ""}`}
        style={{
          inset: "6%",
          background: `radial-gradient(closest-side, ${color}55, ${color}1c 55%, transparent 78%)`,
        }}
      />
      {/* Gimbal rings */}
      <span className="orb-core relative block" style={{ width: size * 0.82, height: size * 0.82 }}>
        <span className="orb-ring orb-ring-a" />
        <span className="orb-ring orb-ring-b" />
        <span className="orb-ring orb-ring-c" />
        <span
          className="absolute rounded-full transition-transform duration-200"
          style={{
            inset: `${(1 - coreScale) * 50}%`,
            background: `radial-gradient(circle at 34% 30%, #ffffff, ${color} 45%, ${color}55)`,
            boxShadow: `0 0 16px ${color}77, inset 0 0 8px ${color}55`,
          }}
        />
      </span>
      {children}
    </span>
  );
}
