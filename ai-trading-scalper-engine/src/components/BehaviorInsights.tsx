"use client";

import { useEffect, useState } from "react";

type Finding = { key: string; title: string; n: number; avgR: number; lostR: number; confidence: "tentative" | "established"; evidence: string; correction: string };
type Data = { closed: number; minClosed: number; findings: Finding[] };

export default function BehaviorInsights({ refreshKey }: { refreshKey: number }) {
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let dead = false;
    fetch("/api/behavior", { cache: "no-store" })
      .then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`); return j as Data; })
      .then((j) => { if (!dead) { setD(j); setErr(""); } })
      .catch((e) => { if (!dead) setErr(e instanceof Error ? e.message : "Unavailable"); });
    return () => { dead = true; };
  }, [refreshKey]);

  return (
    <section aria-label="Learned trading habits" className="mt-5 rounded-xl border border-white/[.08] glass p-4">
      <div className="flex items-center justify-between gap-2">
        <p className="micro-label text-cyan-400/80">Learned from your mistakes</p>
        {d && <span className="font-mono text-[10px] text-zinc-400">{d.closed} closed trades analysed</span>}
      </div>
      {err && <p className="mt-2 text-[11px] text-zinc-400">Habit analysis unavailable: {err}</p>}
      {d && d.closed < d.minClosed && (
        <p className="mt-2 text-xs text-zinc-400">Log at least {d.minClosed} closed trades and TALON will start spotting repeating mistakes ({d.closed} so far). It won&apos;t guess from a handful.</p>
      )}
      {d && d.closed >= d.minClosed && d.findings.length === 0 && (
        <p className="mt-2 text-xs text-emerald-300/90">No losing habits detected in your history. TALON re-checks after every closed trade.</p>
      )}
      {d && d.findings.length > 0 && (
        <ul className="mt-3 space-y-2">
          {d.findings.map((f) => (
            <li key={f.key} className="rounded-lg border border-rose-400/20 bg-rose-500/[.04] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[12.5px] font-semibold text-zinc-100">{f.title}</p>
                <span className={`rounded border px-1.5 py-0.5 font-mono text-[8.5px] uppercase tracking-[.08em] ${f.confidence === "established" ? "border-rose-400/40 text-rose-300" : "border-amber-400/40 text-amber-300"}`}>{f.confidence}</span>
              </div>
              <p className="mt-1 font-mono text-[10.5px] text-zinc-400">{f.evidence} · cost {f.lostR}R</p>
              <p className="mt-1.5 text-[11.5px] leading-snug text-cyan-200/90">Fix: {f.correction}</p>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-[9.5px] text-zinc-500">Warnings also appear in the Risk Guard when you are about to repeat one of these habits.</p>
    </section>
  );
}
