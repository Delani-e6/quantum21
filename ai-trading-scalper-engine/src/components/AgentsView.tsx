"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AgentStatus,
  BacktestMetricsView,
  CoordinatorSummary,
  ProposalView,
  RegimeSnapshot,
} from "@/lib/agents/types";
import { Panel, Empty, TiltCard, labelCls, useTickPulse } from "./shared";
import { INSTRUMENTS, MarketCategory, fmtPct, fmtPrice, instrument } from "@/lib/engine";
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Bot,
  Brain,
  Check,
  ChevronDown,
  CircleDot,
  Clock,
  ExternalLink,
  FlaskConical,
  Gauge,
  History,
  Layers,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sigma,
  Sparkles,
  Square,
  Trash2,
  TrendingUp,
} from "lucide-react";

/* ---------- helpers ---------- */
const fmtTime = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "—");
const fmtDateTime = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");

const STATUS_STYLE: Record<string, string> = {
  proposed: "border-slate-500/40 bg-slate-500/10 text-slate-300",
  backtesting: "border-amber-400/40 bg-amber-400/10 text-amber-200",
  approved: "border-cyan-400/50 bg-cyan-500/15 text-cyan-200 shadow-[0_0_8px_rgba(0,240,255,0.15)]",
  active: "border-emerald-400/50 bg-emerald-500/15 text-emerald-300 shadow-[0_0_8px_rgba(46,230,168,0.15)]",
  rejected: "border-rose-500/35 bg-rose-500/[.07] text-rose-300",
  retired: "border-white/15 glass-soft text-zinc-500",
};
const STATUS_LABEL: Record<string, string> = {
  proposed: "Proposed",
  backtesting: "Backtesting",
  approved: "Approved",
  active: "Active",
  rejected: "Rejected",
  retired: "Retired",
};
const ROLE_STYLE: Record<string, string> = {
  research: "text-sky-300 border-sky-400/30 bg-sky-400/[.08]",
  backtest: "text-amber-200 border-amber-300/30 bg-amber-300/[.08]",
  market_regime: "text-cyan-300 border-cyan-400/30 bg-cyan-400/[.08]",
  risk_guard: "text-rose-300 border-rose-400/30 bg-rose-400/[.08]",
  coordinator: "text-teal-200 border-teal-300/30 bg-teal-300/[.08]",
};
const JOB_STYLE: Record<string, string> = {
  queued: "text-zinc-300 border-white/15 glass-soft",
  running: "text-cyan-200 border-cyan-400/40 bg-cyan-500/[.12]",
  completed: "text-emerald-300 border-emerald-400/35 bg-emerald-400/[.07]",
  failed: "text-rose-300 border-rose-400/35 bg-rose-400/[.07]",
  dead_letter: "text-rose-200 border-rose-400/60 bg-rose-400/[.16]",
};

function num(v: unknown): number {
  return typeof v === "number" && isFinite(v) ? v : 0;
}
function MetricChip({ label, value, tone = "text-zinc-100" }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-lg glass-soft px-2.5 py-1.5">
      <p className="font-mono text-[8px] uppercase tracking-wider text-zinc-600">{label}</p>
      <p className={`mt-0.5 font-mono text-[11.5px] font-bold ${tone}`}>{value}</p>
    </div>
  );
}

type FormState = {
  thresholds: Record<string, number>;
  autoThresholds: Record<string, number>;
  risk: Record<string, number>;
  costs: Record<string, number>;
};
const T_KEYS = ["minTrades", "minProfitFactor", "minExpectancyR", "maxDrawdownPct", "minOosExpectancyR", "maxAverageCostR"] as const;
const R_KEYS = ["accountSize", "maxRiskPerTradePct", "dailyLossCapPct", "maxOpenPositions", "maxPortfolioRiskPct", "cooldownAfterLosses", "cooldownMinutes", "maxAtrPctForEntry"] as const;
const C_KEYS = ["feesBps", "slippageBps"] as const;
const T_LABELS: Record<string, string> = {
  minTrades: "Min trades", minProfitFactor: "Min profit factor", minExpectancyR: "Min expectancy (R)", maxDrawdownPct: "Max drawdown %",
  minOosExpectancyR: "Min OOS expectancy (R)", maxAverageCostR: "Max avg cost (R)",
};
const R_LABELS: Record<string, string> = {
  accountSize: "Account $", maxRiskPerTradePct: "Max risk / trade %", dailyLossCapPct: "Daily loss cap %", maxOpenPositions: "Max open positions",
  maxPortfolioRiskPct: "Max portfolio risk %", cooldownAfterLosses: "Losses before cooldown", cooldownMinutes: "Cooldown minutes", maxAtrPctForEntry: "Max ATR % for entry",
};
const C_LABELS: Record<string, string> = { feesBps: "Fees bps / side", slippageBps: "Slippage bps / side" };

function formFromConfig(status: AgentStatus): FormState {
  const c = status.config;
  return {
    thresholds: Object.fromEntries(T_KEYS.map((k) => [k, num(c.thresholds[k])])),
    autoThresholds: Object.fromEntries(T_KEYS.map((k) => [k, num(c.autoThresholds[k])])),
    risk: Object.fromEntries(R_KEYS.map((k) => [k, num(c.risk[k])])),
    costs: Object.fromEntries(C_KEYS.map((k) => [k, num(c.costs[k])])),
  };
}

/* KPI tile — 3D tilt + Z-pop when a queue/pipeline counter changes. */
function StatTile({ k, v, sub, tone, icon }: { k: string; v: number | string; sub: string; tone: string; icon: React.ReactNode }) {
  const { pulse } = useTickPulse(String(v));
  return (
    <TiltCard max={5} lift={8} className={`rounded-xl border border-white/[.08] glass p-3.5 shadow-sm ${pulse ? "tick-pulse" : ""}`}>
      <p className="micro-label flex items-center gap-1.5 text-cyan-400/80">{icon}{k}</p>
      <p className={`price-hero mt-1 font-mono text-2xl font-bold leading-tight tabular-nums ${tone}`}>{v}</p>
      <p className="mt-1 font-mono text-[10.5px] tabular-nums text-zinc-400">{sub}</p>
    </TiltCard>
  );
}

export default function AgentsView({ notify, onOpenMarket }: { notify: (m: string) => void; onOpenMarket: (symbol: string, timeframe?: string) => void }) {
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [roleFilter, setRoleFilter] = useState<string>("all");
  const [regimeCat, setRegimeCat] = useState<MarketCategory | "all">("all");
  const [form, setForm] = useState<FormState | null>(null);
  const [dirty, setDirty] = useState(false);
  const [showConfig, setShowConfig] = useState(false);
  const [noteFor, setNoteFor] = useState<number | null>(null);
  const [noteText, setNoteText] = useState("");
  const [openEvent, setOpenEvent] = useState<number | null>(null);
  const [lessonStatus, setLessonStatus] = useState<"all" | "active" | "verified" | "superseded">("all");
  const [lessonCat, setLessonCat] = useState<"all" | "crypto" | "deriv" | "forex" | "indices_metals">("all");
  const tickedAtRef = useRef(0);
  const dirtyRef = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const r = await fetch("/api/agents/status", { cache: "no-store" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Status unavailable");
      const next = d as AgentStatus;
      setStatus(next);
      // Keep the guardrail form in sync with the server unless a human is mid-edit.
      setForm((prev) => (dirtyRef.current && prev ? prev : formFromConfig(next)));
      setError(null);
      return next;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Status unavailable");
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const boot = setTimeout(() => { void refresh(); }, 0);
    // Slower poll that sleeps while the tab is hidden; resumes instantly on focus.
    const t = setInterval(() => { if (!document.hidden) void refresh(); }, 8000);
    const onVis = () => { if (!document.hidden) void refresh(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { clearTimeout(boot); clearInterval(t); document.removeEventListener("visibilitychange", onVis); };
  }, [refresh]);

  // Fallback ticker: if the in-process background worker is disabled, the UI keeps
  // the queue moving while this view is open (atomic claims make this safe).
  useEffect(() => {
    if (!status || status.worker.background || status.worker.paused || !status.worker.autoTick) return;
    if (Date.now() - tickedAtRef.current < 6000) return;
    tickedAtRef.current = Date.now();
    fetch("/api/agents/tick", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ max: 2 }) })
      .then(() => refresh())
      .catch(() => {});
  }, [status, refresh]);

  const run = useCallback(
    async (key: string, fn: () => Promise<string | void>) => {
      setBusy(key);
      try {
        const msg = await fn();
        if (msg) notify(msg);
        await refresh();
      } catch (e) {
        const m = e instanceof Error ? e.message : "Action failed";
        setError(m);
        notify(m);
      } finally {
        setBusy(null);
      }
    },
    [notify, refresh],
  );

  const postJson = async (url: string, method: string, body: unknown) => {
    const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error ?? d.message ?? `HTTP ${r.status}`);
    return d;
  };

  const tick = (force = false) => run("tick", async () => {
    const d = await postJson("/api/agents/tick", "POST", { max: 5, force });
    return d.message ?? "Tick complete.";
  });

  const enqueue = (type: string, extra: Record<string, unknown> = {}) => run(`job-${type}`, async () => {
    const d = await postJson("/api/agents/jobs", "POST", { type, ...extra });
    return `Queued ${type} as job #${d.job.id}. ${type === "research.scan" ? "The worker will convert findings into proposals and backtest them." : "The worker will pick it up on the next tick."}`;
  });

  const patchConfig = (patch: Record<string, unknown>, key = "config") => run(key, async () => {
    const d = await postJson("/api/agents/config", "PATCH", patch);
    return d.message ?? "Config updated.";
  });

  const markDirty = (next: FormState) => {
    dirtyRef.current = true;
    setDirty(true);
    setForm(next);
  };

  const saveForm = () => {
    if (!form) return;
    void patchConfig({ thresholds: form.thresholds, autoThresholds: form.autoThresholds, risk: form.risk, costs: form.costs }, "config-save").then(() => {
      dirtyRef.current = false;
      setDirty(false);
    });
  };

  const act = (id: number, action: string, note?: string) => run(`act-${id}-${action}`, async () => {
    const d = await postJson("/api/agents/proposals", "PATCH", { id, action, note });
    setNoteFor(null);
    setNoteText("");
    return d.message;
  });

  const patchLesson = (id: number, action: string, note?: string) =>
    run(`lesson-${id}-${action}`, async () => {
      const d = await postJson("/api/agents/lessons", "PATCH", { id, action, note });
      return d?.lesson ? `Lesson #${id} marked ${d.lesson.status}.` : "Lesson updated.";
    });

  const filteredEvents = useMemo(() => {
    if (!status) return [];
    return roleFilter === "all" ? status.events : status.events.filter((e) => e.agentRole === roleFilter);
  }, [status, roleFilter]);

  const columns = useMemo(() => {
    const props = status?.proposals ?? [];
    return [
      { key: "intake", title: "Proposed / validating", sub: "in the pipeline", items: props.filter((p) => p.status === "proposed" || p.status === "backtesting") },
      { key: "approved", title: "Approved", sub: "passed every gate · needs activation", items: props.filter((p) => p.status === "approved") },
      { key: "active", title: "Active", sub: "human-promoted strategies", items: props.filter((p) => p.status === "active") },
      { key: "rejected", title: "Rejected", sub: "failed gates · reasons kept", items: props.filter((p) => p.status === "rejected") },
      { key: "retired", title: "Retired", sub: "paused from production", items: props.filter((p) => p.status === "retired") },
    ];
  }, [status]);

  if (loading && !status) {
    return (
      <div className="view-3d scene-3d mx-auto max-w-[1700px] px-3 pb-24 pt-8 sm:px-5">
        <div className="grid h-[360px] place-items-center">
          <div className="text-center"><Loader2 className="mx-auto animate-spin text-lime-300" size={26} /><p className="mt-3 font-mono text-[11px] uppercase tracking-[.1em] text-zinc-500">Connecting to the agent queue…</p></div>
        </div>
      </div>
    );
  }
  if (!status) {
    return (
      <div className="view-3d scene-3d mx-auto max-w-[1700px] px-3 pb-24 pt-8 sm:px-5">
        <Panel title="Agent operations unavailable">
          <Empty icon={<AlertTriangle size={20} />} title="Could not read the agent store" body={error ?? "The database did not answer."} action={<button onClick={() => void refresh()} className="rounded-xl bg-lime-300 px-4 py-2.5 text-sm font-bold text-black">Retry</button>} />
        </Panel>
      </div>
    );
  }

  const q = status.queue;
  const risk = status.risk;
  const summary: CoordinatorSummary | null = status.summary;
  const regime: RegimeSnapshot | null = status.regime;
  const bull = { color: "text-emerald-300" };

  return (
    <div className="view-3d scene-3d mx-auto max-w-[1700px] px-3 pb-24 pt-8 sm:px-5">
      {/* ---------- Header ---------- */}
      <div className="flex flex-wrap items-end justify-between gap-5 border-b border-white/[.06] pb-5">
        <div className="max-w-3xl">
          <p className="font-mono text-[9px] font-bold uppercase tracking-[.1em] text-cyan-400">04 · Autonomous Strategy Architecture</p>
          <h1 className="mt-1.5 display-tight font-display text-[30px] font-extrabold leading-[.95] text-zinc-50 sm:text-[34px]">
            Multi-Agent Strategy Lab
          </h1>
          <p className="mt-2 max-w-2xl text-xs leading-relaxed text-zinc-400">
            Five asynchronous background agents coordinate via a PostgreSQL queue: research proposes setups, backtest runs friction testing against strict gates, regime monitors volatility, risk guard enforces vetoes, and coordinator maintains the desk brief.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => tick(true)}
            disabled={busy !== null}
            className="flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-cyan-400 to-teal-400 px-3.5 py-2 font-mono text-xs font-bold text-slate-950 shadow-[0_0_12px_rgba(0,240,255,0.25)] transition hover:brightness-110 active:scale-95 disabled:opacity-50"
          >
            {busy === "tick" ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />} Run Tick
          </button>
          <button
            onClick={() => patchConfig({ paused: !status.config.paused }, "pause")}
            disabled={busy !== null}
            className={`flex items-center gap-1.5 rounded-lg border px-3 py-2 font-mono text-xs font-bold transition disabled:opacity-50 ${
              status.config.paused
                ? "border-cyan-400/50 bg-cyan-500/15 text-cyan-200"
                : "border-white/10 glass text-zinc-300 hover:border-white/25 hover:text-white"
            }`}
          >
            {status.config.paused ? <Play size={13} /> : <Pause size={13} />}
            {status.config.paused ? "Resume Worker" : "Pause Worker"}
          </button>
          <button
            onClick={() => void refresh()}
            aria-label="Refresh status"
            className="grid h-8 w-8 place-items-center rounded-lg border border-white/10 text-zinc-400 transition hover:border-cyan-400/50 hover:text-cyan-300"
          >
            <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
          </button>
        </div>
      </div>

      {/* ---------- Stats ---------- */}
      <div className="mt-5 grid grid-cols-2 gap-2.5 lg:grid-cols-5">
        {[
          { k: "Queue Backlog", v: q.queued, sub: `${q.running} running · ${q.oldestQueuedAgeSec !== null ? `${q.oldestQueuedAgeSec}s age` : "clear"}`, tone: "text-zinc-100", icon: <Layers size={13} className="text-cyan-400" /> },
          { k: "Completed Jobs", v: q.completed, sub: `${q.failed} failed · ${q.dead_letter} dead-letter`, tone: "text-emerald-400", icon: <Check size={13} className="text-emerald-400" /> },
          { k: "Approved Setups", v: q.approved, sub: `${q.backtesting + q.proposed} in validation`, tone: "text-cyan-300", icon: <ShieldCheck size={13} className="text-cyan-400" /> },
          { k: "Active in Production", v: q.active, sub: `${q.rejected} rejected · ${q.retired} retired`, tone: "text-emerald-400", icon: <TrendingUp size={13} className="text-emerald-400" /> },
          { k: "Risk Guard Status", v: risk?.standDown ? "STAND-DOWN" : (risk?.decision ?? "n/a"), sub: risk ? `${risk.metrics.openPositions}/${risk.metrics.maxOpenPositions} open · day ${fmtPct(risk.metrics.dailyPnlUsd / Math.max(1, risk.metrics.accountSize) * 100)}` : "unevaluated", tone: risk?.standDown || risk?.decision === "veto" ? "text-rose-400" : risk?.decision === "downgrade" ? "text-amber-300" : "text-emerald-400", icon: risk?.decision === "allow" ? <ShieldCheck size={13} className="text-emerald-400" /> : <ShieldAlert size={13} className="text-amber-400" /> },
        ].map((s) => (
          <StatTile key={s.k} k={s.k} v={s.v} sub={s.sub} tone={s.tone} icon={s.icon} />
        ))}
      </div>

      {/* ---------- Coordinator summary ---------- */}
      <Panel
        className="mt-3"
        title="Coordinator Brief · Real-time Telemetry"
        sub={summary ? `Generated ${fmtDateTime(summary.generatedAt)}` : "Coordinator brief awaiting generation"}
        right={
          <button
            onClick={() => enqueue("coordinator.summarize")}
            disabled={busy !== null}
            className="flex items-center gap-1.5 rounded-md border border-cyan-400/30 bg-cyan-500/10 px-2.5 py-1 font-mono text-[10px] font-bold uppercase tracking-wider text-cyan-200 transition hover:bg-cyan-500/20 disabled:opacity-50"
          >
            <Bot size={12} /> Summarise
          </button>
        }
      >
        {summary ? (
          <>
            <p className="font-display text-base font-semibold leading-snug text-zinc-50">{summary.headline}</p>
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-300">{summary.text}</p>
            {summary.highSignal.length > 0 && (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {summary.highSignal.map((h, i) => (
                  <span key={i} className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-cyan-400/25 bg-cyan-500/[.06] px-2.5 py-0.5 text-[10.5px] leading-snug text-cyan-100">
                    <Sparkles size={10} className="shrink-0 text-cyan-300" />
                    <span className="truncate">{h}</span>
                  </span>
                ))}
              </div>
            )}
            <p className="mt-2.5 font-mono text-[10px] text-zinc-500">
              Command link: say <span className="text-cyan-300">“agent status”</span> on the desk or in voice to receive this telemetry readout.
            </p>
          </>
        ) : (
          <p className="text-xs text-zinc-500 font-mono">No coordinator summary yet. The worker generates one on cadence, or click Summarise.</p>
        )}
      </Panel>

      {/* ---------- Controls ---------- */}
      <div className="mt-3 grid gap-3 xl:grid-cols-[1.15fr_1fr]">
        <Panel
          title="Worker & Manual Dispatch"
          sub={`Background worker ${status.worker.background ? `active · ${Math.round(status.worker.tickIntervalMs / 1000)}s loop` : "standby (UI tick)"}`}
          right={
            <span className={`rounded-md border px-2 py-0.5 font-mono text-[9px] font-bold tracking-wider ${status.worker.paused ? "border-amber-400/40 bg-amber-400/10 text-amber-200" : "border-emerald-400/40 bg-emerald-500/10 text-emerald-300"}`}>
              {status.worker.paused ? "PAUSED" : "RUNNING"} · TICK {fmtTime(status.worker.lastTickAt)}
            </span>
          }
        >
          <div className="flex flex-wrap gap-1.5">
            {[
              { label: "Research Scan", type: "research.scan", icon: <Brain size={12} />, extra: { force: true }, hint: "Web/library findings → proposals → backtests" },
              { label: "Backtest Queue", type: "backtest.run", icon: <FlaskConical size={12} />, hint: "Needs a proposal — use the pipeline cards" },
              { label: "Regime Scan", type: "market_regime.scan", icon: <Gauge size={12} />, hint: "Trend vs chop, ATR, session liquidity" },
              { label: "Risk Guard", type: "risk_guard.evaluate", icon: <ShieldAlert size={12} />, hint: "Re-checks every hard rule now" },
              { label: "Coordinator", type: "coordinator.summarize", icon: <Bot size={12} />, hint: "Rebuilds the brief and may auto-promote" },
            ].map((b) => (
              <button
                key={b.type}
                disabled={busy !== null || (b.type === "backtest.run")}
                title={b.hint}
                onClick={() => enqueue(b.type, b.extra ?? {})}
                className="flex items-center gap-1.5 rounded-lg border border-white/10 glass px-3 py-1.5 font-mono text-[11px] font-bold text-zinc-200 transition hover:border-cyan-400/50 hover:text-cyan-200 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {busy === `job-${b.type}` ? <Loader2 size={12} className="animate-spin" /> : b.icon}
                {b.label}
              </button>
            ))}
          </div>
          <p className="mt-2.5 font-mono text-[10.5px] leading-relaxed text-zinc-400">
            Research cadence is rate-limited to 1 scan per {status.config.researchMinIntervalSec}s; manual dispatch bypasses rate limit once. Every decision is audited.
          </p>
          <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
            <div className="rounded-lg border border-white/[.06] glass p-2.5">
              <p className="font-mono text-[8.5px] font-bold uppercase tracking-[.1em] text-cyan-400/80">Research Source</p>
              <p className="mt-0.5 text-[11.5px] font-bold text-zinc-200">
                {status.capabilities.searchConfigured ? `${status.capabilities.searchProvider.toUpperCase()} Search + Allow-list` : "Deterministic Strategy Library"}
              </p>
              <p className="mt-0.5 text-[10px] leading-snug text-zinc-400">
                {status.capabilities.searchConfigured ? "Domain-filtered strategy discovery." : "Built-in curated strategy hypotheses."}
              </p>
            </div>
            <div className="rounded-lg border border-white/[.06] glass p-2.5">
              <p className="font-mono text-[8.5px] font-bold uppercase tracking-[.1em] text-cyan-400/80">Market Friction</p>
              <p className="mt-0.5 text-[11.5px] font-bold text-zinc-200">Live Candles + Synthetic Fallback</p>
              <p className="mt-0.5 text-[10px] leading-snug text-zinc-400">
                Friction: {status.config.costs.feesBps}bps fees + {status.config.costs.slippageBps}bps slippage per side.
              </p>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              onClick={() => enqueue("research.scan", { payload: { force: true } })}
              disabled={busy !== null}
              className="flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-cyan-400 to-teal-400 px-3.5 py-1.5 font-mono text-xs font-bold text-slate-950 shadow-[0_0_12px_rgba(0,240,255,0.25)] transition hover:brightness-110 disabled:opacity-50"
            >
              <RefreshCw size={12} /> Force Research Scan
            </button>
            <span className="font-mono text-[10px] text-zinc-500">Pipeline: research → backtest → gates → coordinator</span>
          </div>
        </Panel>

        {/* Risk guard */}
        <Panel
          tilt={3}
          title="Risk &amp; execution guard"
          sub="Hard rules enforced before exposure or activation"
          right={<span className={`rounded-full border px-2.5 py-1 font-mono text-[9.5px] font-bold tracking-wider ${risk?.decision === "allow" ? "border-emerald-400/40 bg-emerald-400/[.08] text-emerald-300" : risk?.decision === "downgrade" ? "border-amber-300/40 bg-amber-300/[.08] text-amber-200" : "border-red-400/40 bg-red-400/[.08] text-red-300"}`}>{(risk?.decision ?? "n/a").toUpperCase()}{risk?.standDown ? " · STAND-DOWN" : ""}</span>}
        >
          {risk ? (
            <>
              {risk.reasons.length > 0 ? (
                <ul className="space-y-1.5">
                  {risk.reasons.map((r, i) => <li key={i} className="flex gap-2 text-[12px] leading-relaxed text-zinc-300"><AlertTriangle size={13} className={`mt-0.5 shrink-0 ${risk.decision === "veto" ? "text-red-300" : "text-amber-300"}`} />{r}</li>)}
                </ul>
              ) : (
                <p className="flex items-center gap-2 rounded-xl border border-emerald-400/25 bg-emerald-400/[.05] px-3 py-2.5 text-[12px] text-emerald-200"><ShieldCheck size={14} /> All hard rules satisfied — no stand-down, exposure inside limits.</p>
              )}
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                <MetricChip label="Open positions" value={`${risk.metrics.openPositions}/${risk.metrics.maxOpenPositions}`} />
                <MetricChip label="Exposure" value={`$${risk.metrics.portfolioRiskUsd.toFixed(0)}`} tone={risk.metrics.portfolioRiskUsd > risk.metrics.accountSize * status.config.risk.maxPortfolioRiskPct / 100 ? "text-red-300" : "text-zinc-100"} />
                <MetricChip label="Day P&L" value={`${risk.metrics.dailyPnlUsd >= 0 ? "+" : "−"}$${Math.abs(risk.metrics.dailyPnlUsd).toFixed(0)}`} tone={risk.metrics.dailyPnlUsd < 0 ? "text-red-300" : "text-emerald-300"} />
                <MetricChip label="Daily loss cap" value={`$${risk.metrics.dailyLossCapUsd.toFixed(0)}`} />
                <MetricChip label="Consecutive losses" value={String(risk.metrics.consecutiveLosses)} tone={risk.metrics.consecutiveLosses > 0 ? "text-amber-200" : "text-zinc-100"} />
                <MetricChip label="Cooldown" value={risk.metrics.cooldownUntil ? fmtTime(risk.metrics.cooldownUntil) : "none"} />
                <MetricChip label="Max ATR" value={risk.metrics.maxAtrPct !== null ? `${risk.metrics.maxAtrPct.toFixed(2)}%` : "—"} />
                <MetricChip label="Evaluated" value={fmtTime(risk.evaluatedAt)} />
              </div>
            </>
          ) : (
            <p className="text-sm text-zinc-500">The guard has not evaluated yet. Press <span className="text-zinc-300">Risk guard</span> to run it now.</p>
          )}
          <p className="mt-3 text-[11px] leading-relaxed text-zinc-600">
            Enforced on <span className="text-zinc-400">POST /api/trades</span> for new/activated positions and on every strategy activation. Test paper trades are blocked while a stand-down is active — override the limits below (account, per-trade risk, daily cap, exposure) if they are too tight for your plan.
          </p>
        </Panel>
      </div>

      {/* ---------- Configuration ---------- */}
      <Panel
        className="mt-3"
        title="Guardrails &amp; Automation Policy"
        sub="Human-in-the-loop, auto-promote rules, and quantitative validation gates"
        right={
          <button
            onClick={() => setShowConfig((v) => !v)}
            className="flex items-center gap-1.5 rounded-md border border-white/12 px-2.5 py-1 font-mono text-[9.5px] font-bold uppercase tracking-wider text-zinc-200 hover:border-cyan-400/50"
          >
            <CircleDot size={11} className="text-cyan-400" /> {showConfig ? "Hide" : "Configure"}{dirty ? " · unsaved" : ""}
          </button>
        }
      >
        <div className="grid gap-2.5 md:grid-cols-3">
          {[
            { key: "humanInLoop" as const, label: "Human-in-the-loop", on: status.config.humanInLoop, desc: "Activation of approved setups requires explicit human confirmation. Autonomous promotion disabled." },
            { key: "autoPromote" as const, label: "Auto-promote", on: status.config.autoPromote, desc: "When HITL is off, coordinator auto-promotes strategies clearing stricter auto gates (gated by risk guard)." },
            { key: "autoTick" as const, label: "Autonomous Ticks", on: status.config.autoTick, desc: "Background poller drains the queue and maintains cadence (research, regime, risk, coordinator)." },
          ].map((toggle) => (
            <button
              key={toggle.key}
              onClick={() => patchConfig({ [toggle.key]: !toggle.on }, `toggle-${toggle.key}`)}
              disabled={busy !== null}
              className={`rounded-xl border p-3 text-left transition disabled:opacity-60 ${
                toggle.on
                  ? "border-cyan-400/40 bg-cyan-500/[.06] shadow-[0_0_12px_rgba(0,240,255,0.06)]"
                  : "border-white/[.08] glass hover:border-white/20"
              }`}
            >
              <span className="flex items-center justify-between">
                <span className="text-xs font-bold text-zinc-100">{toggle.label}</span>
                <span className={`flex h-4.5 w-8 items-center rounded-full border transition ${toggle.on ? "border-cyan-400 bg-cyan-400" : "border-white/15 glass-soft"}`}>
                  <span className={`h-3 w-3 rounded-full transition-all ${toggle.on ? "ml-[16px] bg-black" : "ml-0.5 bg-zinc-400"}`} />
                </span>
              </span>
              <span className="mt-1 block text-[10.5px] leading-relaxed text-zinc-400">{toggle.desc}</span>
            </button>
          ))}
        </div>

        {!status.config.humanInLoop && status.config.autoPromote && (
          <p className="mt-3 rounded-lg border border-amber-400/30 bg-amber-400/[.06] px-3 py-2 font-mono text-xs leading-relaxed text-amber-200">
            Auto-promote active (HITL off): setups clearing strict thresholds are activated autonomously under risk guard approval. Every action logs <span className="text-cyan-300">proposal.auto_promoted</span>.
          </p>
        )}

        {showConfig && form && (
          <div className="mt-3.5 space-y-3.5 rounded-xl border border-white/[.08] glass p-3.5">
            <div className="grid gap-3.5 lg:grid-cols-2">
              <div>
                <p className="mb-1.5 font-mono text-[9px] font-bold uppercase tracking-[.1em] text-cyan-300">Backtest Approval Gates</p>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {T_KEYS.map((k) => (
                    <div key={k}>
                      <label className={labelCls}>{T_LABELS[k]}</label>
                      <input
                        type="number"
                        step="any"
                        value={form.thresholds[k]}
                        onChange={(e) => markDirty({ ...form, thresholds: { ...form.thresholds, [k]: Number(e.target.value) } })}
                        className="w-full rounded-md border border-white/10 glass px-2.5 py-1.5 font-mono text-xs tabular-nums text-zinc-100 outline-none focus:border-cyan-400/60"
                      />
                    </div>
                  ))}
                </div>
              </div>
              <div>
                <p className="mb-1.5 font-mono text-[9px] font-bold uppercase tracking-[.1em] text-cyan-300">Auto-Promote Gates (Stricter)</p>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {T_KEYS.map((k) => (
                    <div key={k}>
                      <label className={labelCls}>{T_LABELS[k]}</label>
                      <input
                        type="number"
                        step="any"
                        value={form.autoThresholds[k]}
                        onChange={(e) => markDirty({ ...form, autoThresholds: { ...form.autoThresholds, [k]: Number(e.target.value) } })}
                        className="w-full rounded-md border border-white/10 glass px-2.5 py-1.5 font-mono text-xs tabular-nums text-zinc-100 outline-none focus:border-cyan-400/60"
                      />
                    </div>
                  ))}
                </div>
              </div>
              <div>
                <p className="mb-1.5 font-mono text-[9px] font-bold uppercase tracking-[.1em] text-amber-300">Risk Guard Limits</p>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {R_KEYS.map((k) => (
                    <div key={k}>
                      <label className={labelCls}>{R_LABELS[k]}</label>
                      <input
                        type="number"
                        step="any"
                        value={form.risk[k]}
                        onChange={(e) => markDirty({ ...form, risk: { ...form.risk, [k]: Number(e.target.value) } })}
                        className="w-full rounded-md border border-white/10 glass px-2.5 py-1.5 font-mono text-xs tabular-nums text-zinc-100 outline-none focus:border-cyan-400/60"
                      />
                    </div>
                  ))}
                </div>
              </div>
              <div>
                <p className="mb-1.5 font-mono text-[9px] font-bold uppercase tracking-[.1em] text-zinc-300">Cost Drag Assumptions</p>
                <div className="grid grid-cols-2 gap-2">
                  {C_KEYS.map((k) => (
                    <div key={k}>
                      <label className={labelCls}>{C_LABELS[k]}</label>
                      <input
                        type="number"
                        step="any"
                        value={form.costs[k]}
                        onChange={(e) => markDirty({ ...form, costs: { ...form.costs, [k]: Number(e.target.value) } })}
                        className="w-full rounded-md border border-white/10 glass px-2.5 py-1.5 font-mono text-xs tabular-nums text-zinc-100 outline-none focus:border-cyan-400/60"
                      />
                    </div>
                  ))}
                </div>
                <div className="mt-2.5 flex gap-2">
                  <button
                    onClick={saveForm}
                    disabled={busy !== null || !dirty}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-gradient-to-r from-cyan-400 to-teal-400 px-3 py-1.5 font-mono text-xs font-bold text-slate-950 transition hover:brightness-110 disabled:opacity-40"
                  >
                    {busy === "config-save" ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />} Save Policy
                  </button>
                  <button
                    onClick={() => { dirtyRef.current = false; setDirty(false); setForm(formFromConfig(status)); notify("Reverted unsaved edits."); }}
                    disabled={!dirty}
                    className="rounded-lg border border-white/10 px-3 py-1.5 font-mono text-xs font-semibold text-zinc-400 hover:border-white/20 disabled:opacity-30"
                  >
                    Revert
                  </button>
                </div>
              </div>
            </div>
            <p className="font-mono text-[10px] leading-relaxed text-zinc-500">
              Gates apply instantly to upcoming runs. Round-trip friction is {(status.config.costs.feesBps + status.config.costs.slippageBps) * 2}bps.
            </p>
          </div>
        )}
      </Panel>

      {/* ---------- Pipeline ---------- */}
      <div className="mt-3">
        <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="display-tight font-display text-lg font-bold text-zinc-50">Strategy pipeline</h2>
            <p className="text-[12px] text-zinc-500">Proposed → backtested → approved → active. Rejections keep their reasons. {status.proposals.length} proposal{status.proposals.length === 1 ? "" : "s"} tracked.</p>
          </div>
          {status.activeStrategies.length > 0 && (
            <p className="text-[11px] text-emerald-300">{status.activeStrategies.length} active: {status.activeStrategies.map((p) => p.name.split(" — ")[0]).join(" · ")}</p>
          )}
        </div>
        <div className="no-scrollbar flex gap-3 overflow-x-auto pb-2 xl:grid xl:grid-cols-5 xl:overflow-visible">
          {columns.map((col) => (
            <div key={col.key} className="flex w-[290px] shrink-0 flex-col gap-2.5 xl:w-auto">
              <div className="flex items-center justify-between rounded-xl border border-white/[.08] glass px-3 py-2">
                <div><p className="font-mono text-[10px] font-bold uppercase tracking-[.08em] text-zinc-200">{col.title}</p><p className="text-[10px] text-zinc-600">{col.sub}</p></div>
                <span className="font-display text-xl font-bold text-zinc-100">{col.items.length}</span>
              </div>
              {!col.items.length && <p className="rounded-xl border border-dashed border-white/[.08] px-3 py-4 text-[11px] leading-relaxed text-zinc-600">Nothing here yet.</p>}
              {col.items.map((p) => (
                <ProposalCard
                  key={p.id}
                  p={p}
                  busy={busy}
                  humanInLoop={status.config.humanInLoop}
                  noteOpen={noteFor === p.id}
                  noteText={noteText}
                  setNoteText={setNoteText}
                  onOpenNote={() => { setNoteFor(noteFor === p.id ? null : p.id); setNoteText(""); }}
                  act={act}
                  onOpenMarket={onOpenMarket}
                  autoPromoteArmed={status.config.autoPromote && !status.config.humanInLoop}
                />
              ))}
            </div>
          ))}
        </div>
      </div>

      {/* ---------- Mistake Ledger & Evolution ---------- */}
      <div className="mt-3 grid gap-3 xl:grid-cols-[1fr_1.1fr]">
        <Panel
          title="Mistake Ledger · post-mortem lessons"
          sub="Recurring failure modes the desk has attributed and queued reflection jobs to study. Human review stays required."
          right={
            <div className="flex flex-wrap gap-1">
              {(["all", "active", "verified", "superseded"] as const).map((s) => (
                <button
                  key={s}
                  onClick={() => setLessonStatus(s)}
                  className={`rounded-full px-2.5 py-0.5 font-mono text-[9px] font-bold tracking-wider ${lessonStatus === s ? "bg-cyan-400 text-black" : "border border-white/10 text-zinc-400 hover:text-white"}`}
                >
                  {s.toUpperCase()}
                </button>
              ))}
              {(["all", "crypto", "deriv", "forex", "indices_metals"] as const).map((c) => (
                <button
                  key={`cat-${c}`}
                  onClick={() => setLessonCat(c)}
                  className={`rounded-full px-2.5 py-0.5 font-mono text-[9px] font-bold tracking-wider ${lessonCat === c ? "bg-teal-400 text-black" : "border border-white/10 text-zinc-400 hover:text-white"}`}
                >
                  {c === "indices_metals" ? "INDICES/METALS" : c.toUpperCase()}
                </button>
              ))}
            </div>
          }
        >
          {!status.lessons.length ? (
            <Empty
              icon={<History size={18} />}
              title="No mistakes recorded yet"
              body="Lessons appear after a paper trade closes at a loss, a backtest rejects a proposal, Risk Guard vetoes a setup, or a job dead-letters."
            />
          ) : (
            <>
              <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                <MetricChip label="Total lessons" value={String(status.lessonCounts.total)} />
                <MetricChip label="Active advisories" value={String(status.lessonCounts.active)} tone="text-amber-200" />
                <MetricChip label="Verified by human" value={String(status.lessonCounts.verified)} tone="text-emerald-300" />
                <MetricChip label="Active cooldowns" value={String(status.lessonCounts.cooldownsActive)} tone="text-rose-300" />
              </div>
              <div className="cv-list max-h-[320px] space-y-2 overflow-y-auto">
                {status.lessons
                  .filter((l) => lessonStatus === "all" || l.status === lessonStatus)
                  .filter((l) => lessonCat === "all" || l.category === lessonCat)
                  .slice(0, 30)
                  .map((l) => (
                    <div key={l.id} className="rounded-xl border border-white/[.08] glass p-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`rounded border px-1.5 py-0.5 font-mono text-[8.5px] font-bold tracking-wider ${
                            l.sourceType === "trade_loss"
                              ? "border-rose-400/35 bg-rose-500/10 text-rose-200"
                              : l.sourceType === "risk_veto"
                              ? "border-amber-400/35 bg-amber-400/10 text-amber-200"
                              : l.sourceType === "oos_decay"
                              ? "border-fuchsia-400/35 bg-fuchsia-500/10 text-fuchsia-200"
                              : "border-sky-400/35 bg-sky-500/10 text-sky-200"
                          }`}
                        >
                          {l.sourceType.replace(/_/g, " ").toUpperCase()}
                        </span>
                        <span className="rounded border border-white/12 px-1.5 py-0.5 font-mono text-[8.5px] font-bold tracking-wider text-zinc-300">
                          {l.failureCode.replace(/_/g, " ").toUpperCase()}
                        </span>
                        <span className="rounded border border-white/12 px-1.5 py-0.5 font-mono text-[8.5px] tracking-wider text-zinc-400">
                          {instrument(l.symbol).label} · {l.timeframe} · {l.category}
                        </span>
                        <span className="ml-auto rounded border border-white/10 px-1.5 py-0.5 font-mono text-[8.5px] tracking-wider text-zinc-400">
                          n={l.sampleCount} · conf {(l.confidence * 100).toFixed(0)}%
                        </span>
                        <span
                          className={`rounded border px-1.5 py-0.5 font-mono text-[8.5px] font-bold tracking-wider ${
                            l.status === "verified"
                              ? "border-emerald-400/35 bg-emerald-500/10 text-emerald-200"
                              : l.status === "superseded"
                              ? "border-white/12 glass-soft text-zinc-500"
                              : "border-amber-400/35 bg-amber-400/10 text-amber-200"
                          }`}
                        >
                          {l.status.toUpperCase()}
                        </span>
                      </div>
                      <p className="mt-1.5 font-mono text-[10.5px] leading-relaxed text-zinc-300">{l.rootCause}</p>
                      <p className="mt-1 font-mono text-[10px] leading-relaxed text-cyan-300/80">→ {l.ruleAdjustment}</p>
                      <div className="mt-2 flex flex-wrap items-center gap-1">
                        <button
                          onClick={() => void patchLesson(l.id, "verify", "Marked useful by operator")}
                          disabled={busy !== null}
                          className="rounded border border-emerald-400/35 bg-emerald-500/10 px-2 py-0.5 font-mono text-[9.5px] font-semibold text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-40"
                        >
                          Verify
                        </button>
                        <button
                          onClick={() => void patchLesson(l.id, "supersede", "Superseded by newer evidence")}
                          disabled={busy !== null}
                          className="rounded border border-white/12 px-2 py-0.5 font-mono text-[9.5px] font-semibold text-zinc-300 hover:border-white/30 disabled:opacity-40"
                        >
                          Supersede
                        </button>
                        <button
                          onClick={() => void patchLesson(l.id, "reactivate", "Reactivated by operator")}
                          disabled={busy !== null}
                          className="rounded border border-white/12 px-2 py-0.5 font-mono text-[9.5px] font-semibold text-zinc-300 hover:border-white/30 disabled:opacity-40"
                        >
                          Reactivate
                        </button>
                        <span className="ml-auto font-mono text-[8.5px] text-zinc-600">
                          #{l.id} · {fmtTime(l.createdAt)} · feed {l.feedSource}
                        </span>
                      </div>
                    </div>
                  ))}
              </div>
            </>
          )}
        </Panel>

        <div className="space-y-3">
          <Panel
            title="Evolution Ledger · bounded weight adjustments"
            sub="Adjustments are capped at ±15% and stay advisory until 5 corroborating samples. OOS decay automatically decays the adjustment."
          >
            {!status.weightLedger.length ? (
              <p className="text-xs leading-relaxed text-zinc-500">
                No adjustments recorded yet. The ledger records small, bounded penalties or boosts per component and category.
              </p>
            ) : (
              <div className="max-h-[220px] space-y-1.5 overflow-y-auto">
                {status.weightLedger.slice(0, 18).map((w) => (
                  <div key={w.id} className="flex items-center gap-2 rounded-lg border border-white/[.07] glass px-2.5 py-2">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-mono text-[10px] font-semibold text-zinc-200">
                        {w.component} · {w.symbol === "*" ? w.category : instrument(w.symbol).label}
                      </span>
                      <span className="block truncate font-mono text-[9px] text-zinc-500">
                        {w.regimeTag} · {w.sampleCount}/5 samples
                      </span>
                    </span>
                    <span
                      className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] font-bold tabular-nums ${
                        w.adjustmentPct < 0 ? "border-rose-400/35 text-rose-200" : w.adjustmentPct > 0 ? "border-emerald-400/35 text-emerald-200" : "border-white/12 text-zinc-400"
                      }`}
                    >
                      {w.adjustmentPct > 0 ? "+" : ""}
                      {w.adjustmentPct.toFixed(1)}%
                    </span>
                    <span
                      className={`rounded border px-1.5 py-0.5 font-mono text-[9px] font-bold tracking-wider ${
                        w.status === "applied"
                          ? "border-emerald-400/35 bg-emerald-500/10 text-emerald-200"
                          : w.status === "decayed"
                          ? "border-fuchsia-400/35 bg-fuchsia-500/10 text-fuchsia-200"
                          : "border-white/12 glass-soft text-zinc-400"
                      }`}
                    >
                      {w.status.toUpperCase()}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </Panel>

          <Panel title="Active cooldowns" sub="Advisory pauses created from repeated failures. Risk Guard enforcement is unchanged.">
            {!status.learningCooldowns.length ? (
              <p className="text-xs leading-relaxed text-zinc-500">No active cooldowns.</p>
            ) : (
              <div className="space-y-1.5">
                {status.learningCooldowns.slice(0, 10).map((c) => (
                  <div key={c.id} className="rounded-lg border border-white/[.07] glass px-2.5 py-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[10px] font-semibold text-zinc-200">{c.cooldownKey}</span>
                      <span className="ml-auto font-mono text-[9px] text-zinc-500">expires {fmtTime(c.expiresAt)}</span>
                    </div>
                    <p className="mt-1 font-mono text-[9.5px] leading-relaxed text-zinc-400">{c.reason}</p>
                  </div>
                ))}
              </div>
            )}
          </Panel>
        </div>
      </div>

      {/* ---------- Regime + Audit ---------- */}
      <div className="mt-3 grid gap-3 xl:grid-cols-[1fr_1.1fr]">
        <Panel
          title="Market regime snapshot"
          sub={regime ? `${regime.summary}` : "The regime agent has not scanned yet"}
          right={regime ? <span className="font-mono text-[10px] text-zinc-500">{fmtTime(regime.generatedAt)} · {regime.source}</span> : undefined}
        >
          <div className="mb-2.5 flex flex-wrap items-center gap-1">
            {([
              { id: "all", label: "All" },
              { id: "crypto", label: "Crypto" },
              { id: "deriv", label: "Deriv" },
              { id: "forex", label: "Forex" },
              { id: "indices", label: "Indices & Metals" },
            ] as const).map((t) => (
              <button
                key={t.id}
                onClick={() => setRegimeCat(t.id)}
                className={`rounded-md border px-2 py-0.5 font-mono text-[9.5px] font-bold transition ${
                  regimeCat === t.id
                    ? "border-cyan-400/50 bg-cyan-500/15 text-cyan-200"
                    : "border-white/[.08] text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
          {!regime ? (
            <p className="text-sm text-zinc-500">Press <span className="text-zinc-300">Regime Scan</span> to map trend vs chop, asset-class ATR bands and session liquidity across all {INSTRUMENTS.length} instruments.</p>
          ) : (
            <div className="max-h-[380px] overflow-auto">
              <table className="w-full min-w-[540px] text-left text-[11.5px] tabular-nums">
                <thead className="sticky top-0 glass font-mono text-[9px] uppercase tracking-[.08em] text-zinc-500">
                  <tr>
                    {["Market", "Price", "Regime", "Bias", "ADX", "ATR %", "RSI", "VWAP"].map((h) => (
                      <th key={h} className="py-2 pr-3 font-bold">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {regime.instruments
                    .filter((i) => regimeCat === "all" || (i.category ?? instrument(i.symbol).category) === regimeCat)
                    .map((i) => (
                      <tr key={i.symbol} onClick={() => onOpenMarket(i.symbol, "15m")} className="cursor-pointer border-t border-white/[.05] hover:bg-white/[.075]">
                        <td className="py-1.5 pr-3 font-mono font-bold text-zinc-100">
                          {i.label}
                          <span className="ml-1.5 text-[8px] font-normal uppercase text-zinc-500">{i.source ?? ""}</span>
                        </td>
                        <td className="py-1.5 pr-3 font-mono text-zinc-300">{fmtPrice(i.price, i.symbol)}</td>
                        <td className="py-1.5 pr-3 text-zinc-300">{i.regime}</td>
                        <td className={`py-1.5 pr-3 font-mono font-bold ${i.bias === "LONG" ? "text-emerald-400" : i.bias === "SHORT" ? "text-rose-400" : "text-amber-300"}`}>{i.bias}</td>
                        <td className="py-1.5 pr-3 font-mono text-zinc-400">{i.adx.toFixed(0)}</td>
                        <td className={`py-1.5 pr-3 font-mono ${i.highVolatility ? "font-bold text-amber-300" : "text-zinc-400"}`} title={`Cap: ${(i.atrCapPct ?? instrument(i.symbol).atrCapPct).toFixed(2)}%`}>
                          {i.atrPct.toFixed(2)}%
                        </td>
                        <td className="py-1.5 pr-3 font-mono text-zinc-400">{i.rsi.toFixed(0)}</td>
                        <td className="py-1.5 font-mono text-zinc-400">{i.vwapDist.toFixed(1)}A</td>
                      </tr>
                    ))}
                </tbody>
              </table>
              <p className="mt-2 text-[10.5px] text-zinc-500">Session: {regime.session.name} · {regime.session.quality} liquidity. Highlighted ATR readings exceed that asset class&apos;s own ATR comfort cap and feed the guard&apos;s per-symbol volatility rules.</p>
            </div>
          )}
        </Panel>

        <Panel
          title="Audit log · every decision is explainable"
          sub="Research findings, backtest outcomes, guard vetoes, promotions"
          right={
            <div className="flex flex-wrap gap-1">
              {["all", "research", "backtest", "market_regime", "risk_guard", "coordinator"].map((r) => (
                <button key={r} onClick={() => setRoleFilter(r)} className={`rounded-full px-2 py-0.5 font-mono text-[9px] font-bold tracking-wider ${roleFilter === r ? "bg-cyan-400 text-black" : "border border-white/10 text-zinc-400 hover:text-white"}`}>{r.replace("market_regime", "regime").replace("risk_guard", "guard").toUpperCase()}</button>
              ))}
            </div>
          }
          pad={false}
        >
          <div className="max-h-[420px] overflow-y-auto">
            {!filteredEvents.length && <p className="p-5 text-sm text-zinc-500">No events for this agent yet.</p>}
            {filteredEvents.map((e) => (
              <div key={e.id} className="border-b border-white/[.05] last:border-0">
                <button onClick={() => setOpenEvent(openEvent === e.id ? null : e.id)} className="flex w-full items-start gap-2.5 px-4 py-2.5 text-left hover:bg-white/[.075]">
                  <span className={`mt-0.5 shrink-0 rounded-md border px-1.5 py-0.5 font-mono text-[8.5px] font-bold uppercase tracking-wider ${ROLE_STYLE[e.agentRole] ?? "border-white/10 text-zinc-400"}`}>{e.agentRole.replace("market_regime", "regime").replace("risk_guard", "guard").replace("coordinator", "coord")}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-mono text-[10px] text-zinc-500">{e.eventType}{e.entityType ? ` · ${e.entityType.replace("strategy_proposal", "proposal")} #${e.entityId}` : ""}</span>
                    <span className="mt-0.5 block text-[12px] leading-snug text-zinc-300">{e.message}</span>
                  </span>
                  <span className="shrink-0 font-mono text-[9.5px] text-zinc-600">{fmtTime(e.createdAt)}</span>
                  <ChevronDown size={12} className={`mt-1 shrink-0 text-zinc-600 transition ${openEvent === e.id ? "rotate-180" : ""}`} />
                </button>
                {openEvent === e.id && (
                  <pre className="mx-4 mb-3 max-h-56 overflow-auto rounded-xl border border-white/[.07] glass-soft p-3 font-mono text-[10px] leading-relaxed text-zinc-400">{JSON.stringify(e.metadata, null, 2)}</pre>
                )}
              </div>
            ))}
          </div>
        </Panel>
      </div>

      {/* ---------- Jobs ---------- */}
      <Panel className="mt-3" title="Queue" sub="Atomic claims (FOR UPDATE SKIP LOCKED) · exponential backoff retries · dead-letter after max attempts" pad={false}>
        {!status.jobs.length ? <p className="p-5 text-sm text-zinc-500">No jobs yet. The worker enqueues cadence jobs (research, regime, risk guard, coordinator) as soon as it runs.</p> : (
          <div className="cv-list max-h-[340px] overflow-auto">
            <table className="w-full min-w-[760px] text-left font-mono text-[11px]">
              <thead className="sticky top-0 glass text-[9px] uppercase tracking-[.08em] text-zinc-500"><tr>{["#", "Job", "Agent", "Status", "Attempts", "Run after", "Detail"].map((h) => <th key={h} className="px-4 py-2.5 font-bold">{h}</th>)}</tr></thead>
              <tbody>
                {status.jobs.map((j) => (
                  <tr key={j.id} className="border-t border-white/[.05] text-zinc-300 hover:bg-white/[.075]">
                    <td className="px-4 py-2 text-zinc-600">{j.id}</td>
                    <td className="px-4 py-2 text-zinc-100">{j.jobType}{j.jobType === "backtest.run" && j.payload?.proposalId ? <span className="text-zinc-600"> → #{String(j.payload.proposalId)}</span> : null}</td>
                    <td className="px-4 py-2 text-zinc-400">{j.agentRole.replace("market_regime", "regime").replace("risk_guard", "guard")}</td>
                    <td className="px-4 py-2"><span className={`rounded-md border px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider ${JOB_STYLE[j.status] ?? ""}`}>{j.status.replace("dead_letter", "dead-letter")}</span></td>
                    <td className="px-4 py-2 text-zinc-400">{j.attempts}/{j.maxAttempts}</td>
                    <td className="px-4 py-2 text-zinc-500">{fmtTime(j.runAfter)}</td>
                    <td className="max-w-[300px] truncate px-4 py-2 text-zinc-500" title={j.errorMessage ?? ""}>{j.errorMessage ?? (j.status === "running" ? `claimed by ${j.lockedBy ?? "worker"}` : "—")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <p className="mt-5 flex gap-2 text-xs leading-relaxed text-zinc-500">
        <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-300" />
        <span>
          <b className="text-zinc-300">Configuration boundaries:</b> agents may research, backtest, write proposals and events, and promote only when auto-promote is armed with human-in-the-loop disabled — and never past the risk guard. They cannot edit source files, place real orders, or touch live exchange keys; the desk remains paper-only. All research findings without a configured search key are deterministic library entries, clearly tagged, not live intelligence.
        </span>
      </p>
    </div>
  );
}

/* ---------- Proposal card ---------- */
function ProposalCard({
  p, busy, humanInLoop, noteOpen, noteText, setNoteText, onOpenNote, act, onOpenMarket, autoPromoteArmed,
}: {
  p: ProposalView;
  busy: string | null;
  humanInLoop: boolean;
  noteOpen: boolean;
  noteText: string;
  setNoteText: (v: string) => void;
  onOpenNote: () => void;
  act: (id: number, action: string, note?: string) => void;
  onOpenMarket: (symbol: string, timeframe?: string) => void;
  autoPromoteArmed: boolean;
}) {
  const m: BacktestMetricsView | undefined = p.latestBacktest?.metrics;
  const firstSymbol = p.assetScope.split(",")[0]?.trim() || "BTCUSDT";
  const [expanded, setExpanded] = useState(false);
  const busyAny = busy !== null;
  const pf = num(m?.profitFactor);
  const trades = num(m?.trades);
  const exp = num(m?.expectancyR);
  const dd = num(m?.maxDrawdownPct);
  const oos = num(m?.outOfSample?.expectancyR);
  const risk = p.rules;
  return (
    <div key={p.status} data-status={p.status} className="pipeline-card">
    <TiltCard
      max={4}
      lift={6}
      className={`rounded-xl border p-3 ${
        p.status === "active"
          ? "border-emerald-400/40 bg-emerald-500/[.035] shadow-[0_0_16px_rgba(46,230,168,0.06)]"
          : p.status === "approved"
          ? "border-cyan-400/35 bg-cyan-500/[.035] shadow-[0_0_16px_rgba(0,240,255,0.06)]"
          : p.status === "rejected"
          ? "border-white/[.06] glass"
          : "border-white/[.08] glass"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-mono text-[8.5px] text-zinc-500">
            #{p.id}{p.parentStrategyId ? ` · child of #${p.parentStrategyId}` : ""} · {p.origin.replace("research_web", "web research").replace("mutation", "mutation")}
          </p>
          <h3 className="mt-0.5 font-display text-[13px] font-bold leading-tight tracking-[-0.01em] text-zinc-100">{p.name}</h3>
        </div>
        <span className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[8px] font-bold uppercase tracking-wider ${STATUS_STYLE[p.status]}`}>
          {STATUS_LABEL[p.status]}
        </span>
      </div>

      <p className="mt-1 font-mono text-[9.5px] text-zinc-400">
        {p.assetScope} · {p.timeframe} · {risk.strategy.replace(/_/g, " ")} · stop {risk.params.stopAtr}×ATR · target {risk.params.targetR}R{risk.params.minAdx > 0 ? ` · ADX≥${risk.params.minAdx}` : ""}
      </p>

      <p className={`verdict-text mt-1.5 text-[11.5px] text-zinc-400 font-sans ${expanded ? "" : "line-clamp-2"}`}>
        {p.summary}
      </p>

      {p.latestBacktest && (
        <div className="mt-2.5">
          <div className="grid grid-cols-3 gap-1">
            <MetricChip label="Profit Factor" value={pf ? pf.toFixed(2) : "—"} tone={p.latestBacktest.passed ? "text-emerald-400" : "text-zinc-300"} />
            <MetricChip label="Trades" value={String(trades)} />
            <MetricChip label="Expectancy" value={`${exp >= 0 ? "+" : "−"}${Math.abs(exp).toFixed(2)}R`} tone={exp > 0 ? "text-emerald-400" : "text-rose-400"} />
            <MetricChip label="Max DD" value={`${dd.toFixed(1)}%`} tone={dd > 15 ? "text-amber-300" : "text-zinc-300"} />
            <MetricChip label="OOS Exp" value={`${oos >= 0 ? "+" : "−"}${Math.abs(oos).toFixed(2)}R`} tone={oos > 0 ? "text-emerald-400" : "text-rose-400"} />
            <MetricChip label="Win Rate" value={`${num(m?.winRatePct).toFixed(0)}%`} />
          </div>
          <p className="mt-1 font-mono text-[8.5px] tabular-nums text-zinc-500">
            {p.latestBacktest.passed ? "✓ passed gates" : "✗ failed gates"} · run #{p.latestBacktest.id} · {p.backtestCount} run{p.backtestCount === 1 ? "" : "s"} · cost {num(m?.avgCostR).toFixed(2)}R/t · data {m?.dataSource ?? "—"}
          </p>
          {!p.latestBacktest.passed && p.latestBacktest.rejectionReasons.length > 0 && (
            <ul className="mt-1.5 space-y-0.5 rounded border border-rose-500/20 bg-rose-500/[.03] px-2 py-1.5">
              {p.latestBacktest.rejectionReasons.slice(0, expanded ? 8 : 2).map((r, i) => (
                <li key={i} className="font-mono text-[9.5px] leading-snug text-rose-300">· {r}</li>
              ))}
              {!expanded && p.latestBacktest.rejectionReasons.length > 2 && (
                <li className="font-mono text-[9px] text-zinc-500">+{p.latestBacktest.rejectionReasons.length - 2} more…</li>
              )}
            </ul>
          )}
          <button onClick={() => setExpanded((v) => !v)} className="mt-1 font-mono text-[9px] font-bold uppercase tracking-wider text-cyan-400 hover:text-cyan-200">
            {expanded ? "Hide telemetry" : "Inspect full metrics"}
          </button>
          {expanded && (
            <div className="mt-1.5 rounded border border-white/[.06] glass px-2.5 py-2 font-mono text-[9px] leading-relaxed text-zinc-400">
              <p>{p.latestBacktest.datasetRange || "dataset range n/a"}</p>
              <p className="mt-1">IS {num(m?.inSample?.expectancyR).toFixed(2)}R ({num(m?.inSample?.trades)}t) · OOS {oos.toFixed(2)}R ({num(m?.outOfSample?.trades)}t) · Sharpe {num(m?.tradeSharpe).toFixed(2)} · avg hold {num(m?.avgHoldBars).toFixed(0)}b</p>
              <p className="mt-0.5">costs {p.latestBacktest.feesBps}bps fees + {p.latestBacktest.slippageBps}bps slippage</p>
            </div>
          )}
        </div>
      )}

      {p.sourceUrls.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {p.sourceUrls.slice(0, 3).map((u) => (
            <a key={u} href={u} target="_blank" rel="noreferrer noopener" className="inline-flex max-w-full items-center gap-1 rounded border border-white/[.08] glass px-2 py-0.5 font-mono text-[8.5px] text-cyan-300/90 hover:border-cyan-400/40">
              <ExternalLink size={8} className="shrink-0" /><span className="truncate">{u.replace(/^https?:\/\/(www\.)?/, "").split("/")[0]}</span>
            </a>
          ))}
        </div>
      )}

      <div className="mt-2.5 flex flex-wrap gap-1">
        {p.status === "approved" && (
          <button
            onClick={() => act(p.id, "activate")}
            disabled={busyAny}
            className="flex items-center gap-1 rounded-md bg-gradient-to-r from-emerald-400 to-teal-300 px-2.5 py-1 font-mono text-[10px] font-bold text-slate-950 shadow-[0_0_8px_rgba(46,230,168,0.25)] transition hover:brightness-110 disabled:opacity-50"
          >
            {busy === `act-${p.id}-activate` ? <Loader2 size={10} className="animate-spin" /> : <TrendingUp size={10} />} Activate
          </button>
        )}
        {p.status === "active" && (
          <button
            onClick={() => { void onOpenMarket(firstSymbol, p.timeframe); }}
            className="flex items-center gap-1 rounded-md border border-cyan-400/40 bg-cyan-500/10 px-2.5 py-1 font-mono text-[10px] font-bold text-cyan-200 hover:bg-cyan-500/20"
          >
            <ArrowUpRight size={10} /> Open {firstSymbol.replace("USDT", "")} {p.timeframe}
          </button>
        )}
        {["approved", "active"].includes(p.status) && (
          <button
            onClick={() => act(p.id, "retire", "Retired from Agent Operations")}
            disabled={busyAny}
            className="flex items-center gap-1 rounded-md border border-white/10 px-2 py-1 font-mono text-[10px] font-semibold text-zinc-400 hover:border-amber-400/50 hover:text-amber-300 disabled:opacity-50"
          >
            {busy === `act-${p.id}-retire` ? <Loader2 size={10} className="animate-spin" /> : <Pause size={10} />} Retire
          </button>
        )}
        {["proposed", "backtesting", "rejected"].includes(p.status) && (
          <>
            <button
              onClick={() => act(p.id, "revalidate")}
              disabled={busyAny}
              className="flex items-center gap-1 rounded-md border border-cyan-500/30 bg-cyan-500/[.05] px-2 py-1 font-mono text-[10px] font-semibold text-cyan-300 hover:border-cyan-400 disabled:opacity-50"
              title="Re-run the backtest on fresh candles"
            >
              {busy === `act-${p.id}-revalidate` ? <Loader2 size={10} className="animate-spin" /> : <RefreshCw size={10} />} Re-test
            </button>
            {p.status === "rejected" && p.latestBacktest && (
              <button
                onClick={onOpenNote}
                disabled={busyAny}
                className="flex items-center gap-1 rounded-md border border-amber-400/40 bg-amber-400/10 px-2 py-1 font-mono text-[10px] font-semibold text-amber-200 hover:bg-amber-400/20 disabled:opacity-50"
                title="Human override: approve despite failed gates, with a written reason"
              >
                <Gauge size={10} /> Override
              </button>
            )}
            <button
              onClick={() => act(p.id, "reject", "Rejected manually from Agent Operations")}
              disabled={busyAny || p.status === "rejected"}
              className="flex items-center gap-1 rounded-md border border-white/10 px-2 py-1 font-mono text-[10px] font-semibold text-zinc-500 hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-30"
            >
              <Trash2 size={10} /> Reject
            </button>
          </>
        )}
      </div>

      {noteOpen && (
        <div className="mt-2 rounded border border-amber-400/30 bg-amber-400/[.06] p-2">
          <p className="font-mono text-[9.5px] leading-snug text-amber-200">Record explicit reasoning for human override:</p>
          <textarea
            value={noteText}
            onChange={(e) => setNoteText(e.target.value)}
            rows={2}
            placeholder="Reason (min 6 characters)…"
            className="mt-1.5 w-full rounded border border-white/10 glass px-2 py-1 font-mono text-xs text-zinc-100 outline-none focus:border-amber-400/60"
          />
          <div className="mt-1.5 flex gap-1.5">
            <button
              onClick={() => act(p.id, "approve_override", noteText)}
              disabled={busyAny || noteText.trim().length < 6}
              className="flex items-center gap-1 rounded bg-amber-400 px-2.5 py-1 font-mono text-[10px] font-bold text-black hover:bg-amber-300 disabled:opacity-40"
            >
              {busy === `act-${p.id}-approve_override` ? <Loader2 size={10} className="animate-spin" /> : <Check size={10} />} Log override
            </button>
            <button onClick={onOpenNote} className="rounded border border-white/10 px-2 py-1 font-mono text-[10px] text-zinc-400">Cancel</button>
          </div>
        </div>
      )}

      <p className="mt-1.5 font-mono text-[8px] text-zinc-500">
        {p.status === "approved" && !autoPromoteArmed ? "Awaiting human activation" : null}
        {p.status === "approved" && autoPromoteArmed ? "Eligible for coordinator auto-promote" : null}
        {humanInLoop && p.status === "approved" ? " · HITL on" : ""}
      </p>
      {p.status === "active" && (
        <p className="mt-1.5 flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 font-mono text-[8.5px] font-bold text-emerald-300">
          <Square size={8} fill="currentColor" /> PAPER ONLY · no real exchange orders
        </p>
      )}
      {p.status === "backtesting" && (
        <p className="mt-1.5 flex items-center gap-1 font-mono text-[8.5px] text-amber-300/80">
          <Loader2 size={9} className="animate-spin" /> validation in progress
        </p>
      )}
      <p className="mt-1 font-mono text-[8px] text-zinc-600">created {fmtDateTime(p.createdAt)}</p>
    </TiltCard>
    </div>
  );
}
