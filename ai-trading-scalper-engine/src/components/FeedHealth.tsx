"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type Venue = {
  venue: "binance" | "deriv" | "yahoo";
  status: "healthy" | "degraded" | "down" | "idle";
  attempts: number;
  successRatePct: number | null;
  medianMs: number | null;
  lastSuccessAgoSec: number | null;
  lastError: string | null;
  lastErrorAgoSec: number | null;
};
type Health = { overall: "healthy" | "degraded" | "down" | "idle"; allowSim: boolean; venues: Venue[] };

const NAMES: Record<Venue["venue"], string> = { binance: "Binance · crypto", deriv: "Deriv · synthetics", yahoo: "Yahoo · FX, indices, metals" };
const DOT: Record<string, string> = { healthy: "bg-emerald-400", degraded: "bg-amber-400", down: "bg-rose-500", idle: "bg-zinc-500" };
const TXT: Record<string, string> = { healthy: "text-emerald-300", degraded: "text-amber-300", down: "text-rose-300", idle: "text-zinc-400" };
const ago = (s: number | null) => (s === null ? "never" : s < 90 ? `${s}s ago` : `${Math.round(s / 60)}m ago`);

export default function FeedHealth() {
  const [open, setOpen] = useState(false);
  const [h, setH] = useState<Health | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const box = useRef<HTMLDivElement>(null);

  const load = useCallback(async (probe = false) => {
    if (probe) setBusy(true);
    try {
      const r = await fetch(`/api/feeds${probe ? "?probe=1" : ""}`, { cache: "no-store" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      setH(await r.json());
      setErr("");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not read feed health");
    } finally {
      setBusy(false);
    }
  }, []);

  // Light background check so the dot is meaningful before the panel is opened.
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), open ? 10_000 : 30_000);
    return () => clearInterval(t);
  }, [load, open]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDoc); document.removeEventListener("keydown", onKey); };
  }, [open]);

  const overall = err ? "down" : h?.overall ?? "idle";
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={`Feed health: ${overall}`}
        className="flex items-center gap-1.5 rounded-md border border-white/[.09] glass px-2 py-1 font-mono text-[9px] uppercase tracking-[.1em] text-zinc-300 transition hover:border-cyan-400/50"
      >
        <span className={`h-1.5 w-1.5 rounded-full ${DOT[overall]}`} />
        Feeds
      </button>
      {open && (
        <div role="dialog" aria-label="Feed health" className="absolute right-0 top-full z-50 mt-2 w-[min(92vw,340px)] rounded-xl border border-white/[.1] bg-zinc-950/95 p-3 shadow-2xl backdrop-blur">
          <div className="mb-2 flex items-center justify-between">
            <p className="font-mono text-[10px] font-bold uppercase tracking-[.12em] text-zinc-200">Data feed health</p>
            <button type="button" disabled={busy} onClick={() => void load(true)} className="rounded border border-cyan-400/40 bg-cyan-500/10 px-2 py-0.5 font-mono text-[9px] uppercase tracking-[.08em] text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-50">
              {busy ? "Testing…" : "Test now"}
            </button>
          </div>
          {err && <p className="mb-2 text-[11px] text-rose-300">Health endpoint unreachable: {err}</p>}
          {h?.allowSim && <p className="mb-2 rounded border border-amber-400/30 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-200">Simulation is allowed on this server — prices may be fake when a venue is down.</p>}
          <ul className="space-y-2">
            {(h?.venues ?? []).map((v) => (
              <li key={v.venue} className="rounded-lg border border-white/[.06] bg-white/[.02] p-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-zinc-200">{NAMES[v.venue]}</span>
                  <span className={`flex items-center gap-1 font-mono text-[9px] uppercase ${TXT[v.status]}`}>
                    <span className={`h-1.5 w-1.5 rounded-full ${DOT[v.status]}`} />{v.status}
                  </span>
                </div>
                {v.status === "idle" ? (
                  <p className="mt-1 text-[10px] text-zinc-500">No requests yet — open a market on this venue, or press Test now.</p>
                ) : (
                  <p className="mt-1 font-mono text-[10px] text-zinc-400">
                    {v.successRatePct}% ok · {v.medianMs ?? "—"}ms median · last good {ago(v.lastSuccessAgoSec)}
                  </p>
                )}
                {v.lastError && v.status !== "healthy" && <p className="mt-1 break-words text-[10px] text-rose-300/90">{v.lastError} ({ago(v.lastErrorAgoSec)})</p>}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[9.5px] leading-snug text-zinc-500">Server-side view of the venues this app calls. Browser WebSocket streams connect separately and are not counted here.</p>
        </div>
      )}
    </div>
  );
}
