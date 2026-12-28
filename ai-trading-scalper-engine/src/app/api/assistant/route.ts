import { NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { alerts, trades, voiceMessages } from "@/db/schema";
import { INSTRUMENTS, TIMEFRAMES, analyze, clamp, resolveSymbol, runBacktest } from "@/lib/engine";
import { getCandles, getMarket, mapLimit } from "@/lib/market";
import { getAgentStatus, getAgentVoiceBrief } from "@/lib/agents/runtime";
import { getAgentConfig } from "@/lib/agents/db";
import { evaluateRiskGuard } from "@/lib/agents/risk";
import {
  AgentOpsSnapshot,
  AssistantProvider,
  BacktestSnapshot,
  CitationSource,
  ComparisonItem,
  FeedMeta,
  JournalSnapshot,
  MtfRow,
  ScanSummaryRow,
  ToolStep,
  VoiceMessageItem,
  VoiceStyle,
  computePositionAudit,
  parseVoiceIntent,
  resolveAssistantTurn,
  toSpokenText,
} from "@/lib/assistant";

export const dynamic = "force-dynamic";

const okSymbol = (s: unknown) => resolveSymbol(s);
const okTf = (s: unknown) => (typeof s === "string" && TIMEFRAMES.some((t) => t.id === s) ? s : "5m");

function activeProvider(): AssistantProvider {
  if (process.env.OPENAI_API_KEY) return "openai";
  if (process.env.GEMINI_API_KEY) return "gemini";
  return "engine";
}

function serializeRow(r: typeof voiceMessages.$inferSelect): VoiceMessageItem {
  let actionLabels: string[] = [];
  let citations: CitationSource[] = [];
  try {
    const parsed = JSON.parse(r.actionsJson);
    if (Array.isArray(parsed)) {
      actionLabels = parsed.map(String);
    } else if (parsed && typeof parsed === "object") {
      const obj = parsed as { actions?: unknown; citations?: unknown };
      if (Array.isArray(obj.actions)) actionLabels = obj.actions.map(String);
      if (Array.isArray(obj.citations)) citations = obj.citations.map(String) as CitationSource[];
    }
  } catch { /* ignore malformed json */ }
  const source = r.source === "typed" || r.source === "brief" || r.source === "callout" ? r.source : "voice";
  return {
    id: r.id,
    role: r.role === "user" ? "user" : "assistant",
    text: r.text,
    speech: r.speech || undefined,
    source,
    symbol: r.symbol,
    timeframe: r.timeframe,
    actionLabels,
    citations: citations.length ? citations : undefined,
    createdAt: r.createdAt.toISOString(),
  };
}

function encodeActionsMeta(actionLabels: string[], citations: CitationSource[]): string {
  if (!citations.length) return JSON.stringify(actionLabels);
  return JSON.stringify({ actions: actionLabels, citations });
}

async function maybeRefineWithLlm(
  provider: AssistantProvider,
  prompt: string,
  style: VoiceStyle,
  snapshot: Record<string, unknown>,
  fallback: string,
): Promise<{ text: string; used: AssistantProvider }> {
  if (provider === "engine") return { text: fallback, used: "engine" };
  const system = [
    "You are TALON, operating with F.R.I.D.A.Y.-grade desk intelligence: calm, composed, razor-sharp, understated.",
    "Lead immediately with the verdict or primary number, followed by concise rationale. Zero hype, zero filler apologies, zero robotic disclaimers.",
    "Use ONLY the exact numbers from the provided live JSON snapshot. Never invent prices, news, indicators, or win probabilities.",
    "Use BUY/SELL/NO TRADE terminology clearly. Confidence measures 7-engine agreement, never win odds.",
    "Never claim real-money orders are executed or bypass Risk Guard vetoes.",
    style === "concise"
      ? "Keep spoken output tight: 2 to 3 crisp sentences, under 65 words, plain prose only (no markdown, bullets, or emojis)."
      : "Keep spoken output structured and natural: 3 to 5 crisp sentences, under 125 words, plain prose only (no markdown, bullets, or emojis).",
  ].join(" ");
  const userContent = `Trader said: "${prompt}"\n\nLive TALON tool outputs:\n${JSON.stringify(snapshot)}\n\nBaseline desk read:\n${fallback}`;

  try {
    if (provider === "openai" && process.env.OPENAI_API_KEY) {
      const res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        signal: AbortSignal.timeout(6000),
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
        },
        body: JSON.stringify({
          model: process.env.OPENAI_MODEL || "gpt-4o-mini",
          temperature: 0.25,
          max_tokens: style === "concise" ? 160 : 280,
          messages: [
            { role: "system", content: system },
            { role: "user", content: userContent },
          ],
        }),
      });
      if (!res.ok) throw new Error(`OpenAI ${res.status}`);
      const data = await res.json();
      const out = String(data?.choices?.[0]?.message?.content ?? "").trim();
      if (out) return { text: out, used: "openai" };
    }
    if (provider === "gemini" && process.env.GEMINI_API_KEY) {
      const model = process.env.GEMINI_MODEL || "gemini-2.0-flash";
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(process.env.GEMINI_API_KEY)}`,
        {
          method: "POST",
          signal: AbortSignal.timeout(6000),
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: system }] },
            contents: [{ role: "user", parts: [{ text: userContent }] }],
            generationConfig: { temperature: 0.25, maxOutputTokens: style === "concise" ? 160 : 280 },
          }),
        },
      );
      if (!res.ok) throw new Error(`Gemini ${res.status}`);
      const data = await res.json();
      const out = String(data?.candidates?.[0]?.content?.parts?.[0]?.text ?? "").trim();
      if (out) return { text: out, used: "gemini" };
    }
  } catch {
    // Fall back cleanly to deterministic multi-step engine reply
  }
  return { text: fallback, used: "engine" };
}

export async function GET() {
  const provider = activeProvider();
  try {
    const rows = await db.select().from(voiceMessages).orderBy(desc(voiceMessages.id)).limit(40);
    return NextResponse.json({ messages: rows.reverse().map(serializeRow), provider });
  } catch {
    return NextResponse.json({ messages: [], provider });
  }
}

export async function POST(req: Request) {
  const b = await req.json().catch(() => ({}));
  const prompt = String(b.prompt ?? "").trim().slice(0, 500);
  if (!prompt) {
    return NextResponse.json({ error: "Say or type a question first." }, { status: 400 });
  }

  const activeSymbol = okSymbol(b.symbol);
  const activeTf = okTf(b.timeframe);
  const account = clamp(Number(b.account) || 10000, 100, 10_000_000);
  const riskPct = clamp(Number(b.riskPct) || 1, 0.25, 3);
  const style: VoiceStyle = b.style === "detailed" ? "detailed" : "concise";
  const source: "voice" | "typed" | "brief" = b.source === "typed" ? "typed" : b.source === "brief" ? "brief" : "voice";
  const persist = b.persist !== false;

  try {
    const intent = parseVoiceIntent(prompt);
    const isHtfQuestion = !intent.wantsSwitch && /\b(agree|higher|htf|multi|confluence|align)\b/.test(intent.lower);
    const targetSymbol = intent.mentionedSymbol ?? activeSymbol;
    const targetTf = intent.mentionedTf && !isHtfQuestion ? intent.mentionedTf : activeTf;
    const toolTrace: ToolStep[] = [];

    // ---- Step 1: Primary market + 7-engine analysis ----
    const market = await getMarket(targetSymbol, targetTf, intent.needsBacktest ? 1000 : 320);
    const analysis = analyze(market.candles.slice(-320), targetSymbol, targetTf);
    const feed: FeedMeta = {
      source: market.source,
      flowMode: market.flowMode,
      hasOrderBook: market.hasOrderBook,
      marketClosed: market.marketClosed,
      lastCandleAgeSec: market.lastCandleAgeSec,
    };
    toolTrace.push({
      tool: "market.analyze",
      citation: "Chart",
      summary: `${targetSymbol} ${targetTf} · ${market.source} · ${market.flowMode}`,
    });

    // ---- Step 2: Parallel multi-step read-only desk tools ----
    const compareSymbols = intent.needsCompare
      ? Array.from(new Set(intent.mentionedSymbols.length >= 2 ? intent.mentionedSymbols : [activeSymbol, ...intent.mentionedSymbols])).slice(0, 3)
      : [];

    const [mtf, scan, comparisons, journal, agentOps, riskBundle, usdjpyPrice] = await Promise.all([
      // Tool: MTF confluence
      intent.needsMtf
        ? Promise.all(
            TIMEFRAMES.filter((t) => ["15m", "1h", "4h"].includes(t.id)).map(async (tf): Promise<MtfRow> => {
              const { candles: mc } = await getCandles(targetSymbol, tf.id, 240);
              const ma = analyze(mc, targetSymbol, tf.id);
              return {
                timeframe: tf.id, role: tf.role, score: ma.score, confidence: ma.confidence,
                bias: ma.bias, lean: ma.lean, regime: ma.regime, rsi: ma.ind.rsi, adx: ma.ind.adx,
                vwapDist: ma.ind.vwapDist, structure: ma.structure.label, deltaPct: ma.ind.deltaPct, grade: ma.grade,
              };
            }),
          )
        : Promise.resolve<MtfRow[]>([]),

      // Tool: Category-filtered scanner (bounded fan-out: max 8 venue requests in flight)
      intent.needsScan
        ? mapLimit(
            intent.mentionedCategory ? INSTRUMENTS.filter((i) => i.category === intent.mentionedCategory) : INSTRUMENTS,
            8,
            async (inst): Promise<ScanSummaryRow> => {
                const { candles: sc, source: scSrc } = await getCandles(inst.symbol, targetTf, 260);
                const sa = analyze(sc, inst.symbol, targetTf);
                const ref = sc[Math.max(0, sc.length - 25)].c;
                return {
                  symbol: inst.symbol, label: inst.label, short: inst.short, category: inst.category, source: scSrc,
                  price: sa.price, change: ((sa.price - ref) / Math.max(ref, 1e-9)) * 100,
                  bias: sa.bias, lean: sa.lean, grade: sa.grade, confidence: sa.confidence, score: sa.score,
                  passed: sa.passed, regime: sa.regime, playbook: sa.playbook.name,
                  entry: sa.plan.entry, stop: sa.plan.stop, tp2: sa.plan.tp2, rr2: sa.plan.rr2,
                };
              },
          )
        : Promise.resolve<ScanSummaryRow[] | undefined>(undefined),

      // Tool: Multi-symbol comparison
      compareSymbols.length >= 2
        ? Promise.all(
            compareSymbols.map(async (sym): Promise<ComparisonItem> => {
              const md = sym === targetSymbol ? market : await getMarket(sym, targetTf, 260);
              const sa = sym === targetSymbol ? analysis : analyze(md.candles.slice(-260), sym, targetTf);
              const htfChecks = await Promise.all(
                (["15m", "1h", "4h"] as const).map(async (htf) => {
                  const { candles: hc } = await getCandles(sym, htf, 180);
                  return analyze(hc, sym, htf).lean === sa.lean ? 1 : 0;
                }),
              );
              const meta = INSTRUMENTS.find((i) => i.symbol === sym);
              return {
                symbol: sym,
                label: meta?.label ?? sym,
                source: md.source,
                flowMode: md.flowMode,
                analysis: sa,
                htfAgree: htfChecks.reduce<number>((acc, x) => acc + x, 0),
                htfTotal: 3,
              };
            }),
          )
        : Promise.resolve<ComparisonItem[] | undefined>(undefined),

      // Tool: Journal & Alerts
      intent.needsJournal
        ? (async (): Promise<JournalSnapshot> => {
            const [allTrades, activeAlerts] = await Promise.all([
              db.select().from(trades).orderBy(desc(trades.id)).limit(200),
              db.select().from(alerts).where(eq(alerts.active, true)).orderBy(desc(alerts.id)).limit(50),
            ]);
            const openRows = allTrades.filter((t) => t.status === "OPEN");
            const open = await Promise.all(
              openRows.map(async (t) => {
                let rNow: number | null = null;
                try {
                  const { candles: tc } = await getCandles(okSymbol(t.symbol), "5m", 80);
                  const mark = tc[tc.length - 1]?.c;
                  const risk = Math.abs(t.entry - t.stop);
                  if (mark && risk) rNow = ((mark - t.entry) * (t.side === "LONG" ? 1 : -1)) / risk;
                } catch { /* leave null */ }
                return { symbol: t.symbol, side: t.side, entry: t.entry, stop: t.stop, target: t.target, riskAmount: t.riskAmount, rNow };
              }),
            );
            const closed = allTrades.filter((t) => t.status === "CLOSED");
            return {
              open,
              plannedCount: allTrades.filter((t) => t.status === "PLANNED").length,
              closedCount: closed.length,
              wins: closed.filter((t) => (t.rMultiple ?? 0) > 0).length,
              netR: closed.reduce((acc, t) => acc + (t.rMultiple ?? 0), 0),
              netPnl: closed.reduce((acc, t) => acc + (t.pnl ?? 0), 0),
              activeAlerts: activeAlerts.map((x) => ({ symbol: x.symbol, condition: x.condition, price: x.price, note: x.note })),
            };
          })()
        : Promise.resolve<JournalSnapshot | undefined>(undefined),

      // Tool: Agent Ops & Proposals (including backtest gate reasons)
      intent.needsAgentOps || intent.needsLearning
        ? (async (): Promise<AgentOpsSnapshot | null> => {
            try {
              const [st, brief] = await Promise.all([getAgentStatus(), getAgentVoiceBrief()]);
              return {
                paused: st.worker.paused,
                humanInLoop: st.config.humanInLoop,
                autoPromote: st.config.autoPromote,
                queue: {
                  queued: st.queue.queued,
                  running: st.queue.running,
                  completed: st.queue.completed,
                  failed: st.queue.failed,
                  dead_letter: st.queue.dead_letter,
                },
                pipeline: {
                  proposed: st.queue.proposed,
                  backtesting: st.queue.backtesting,
                  approved: st.queue.approved,
                  rejected: st.queue.rejected,
                  active: st.queue.active,
                  retired: st.queue.retired,
                },
                proposals: st.proposals.slice(0, 20),
                recentEvents: st.events.slice(0, 15),
                regime: st.regime,
                risk: st.risk,
                briefHeadline: brief.summary.headline,
                briefText: brief.text,
                lessons: st.lessons.slice(0, 30),
                weightLedger: st.weightLedger.slice(0, 20),
                cooldowns: st.learningCooldowns.slice(0, 12),
                lessonCounts: {
                  total: st.lessonCounts.total,
                  active: st.lessonCounts.active,
                  verified: st.lessonCounts.verified,
                  superseded: st.lessonCounts.superseded,
                  cooldownsActive: st.lessonCounts.cooldownsActive,
                },
              };
            } catch {
              return null;
            }
          })()
        : Promise.resolve<AgentOpsSnapshot | null>(null),

      // Tool: Risk Guard (read-only evaluation + optional trade pre-check)
      intent.needsRiskAudit || intent.isBrief || intent.wantsSwitch
        ? (async () => {
            try {
              const cfg = await getAgentConfig();
              const state = cfg.riskState ?? (await evaluateRiskGuard(cfg, { intent: "state", actor: "agent" }));
              let tradeGuard = state;
              if (intent.isHighImpactWrite) {
                const reqRisk = intent.requestedRiskPct ?? riskPct;
                const audit = computePositionAudit(targetSymbol, analysis.plan.entry, analysis.plan.stop, account, reqRisk);
                tradeGuard = await evaluateRiskGuard(cfg, {
                  intent: "open_trade",
                  symbol: targetSymbol,
                  riskAmount: audit.riskUsd,
                  actor: "human",
                });
              }
              return { riskState: state, tradeGuard };
            } catch {
              return { riskState: null, tradeGuard: null };
            }
          })()
        : Promise.resolve({ riskState: null, tradeGuard: null }),

      // FX quote helper: fetch USD/JPY spot when auditing GBP/JPY sizing
      targetSymbol === "GBPJPY" && intent.needsRiskAudit
        ? getCandles("USDJPY", "5m", 60)
            .then((r) => r.candles[r.candles.length - 1]?.c ?? 161.3)
            .catch(() => 161.3)
        : Promise.resolve(161.3),
    ]);

    if (mtf.length) toolTrace.push({ tool: "mtf.confluence", citation: "MTF", summary: "15m / 1H / 4H matrix" });
    if (scan) toolTrace.push({ tool: "scanner.rank", citation: "Scanner", summary: `${scan.length} markets ranked` });
    if (comparisons?.length) toolTrace.push({ tool: "market.compare", citation: "Chart", summary: comparisons.map((c) => c.label).join(" vs ") });
    if (riskBundle.riskState) toolTrace.push({ tool: "risk_guard.audit", citation: "Risk Guard", summary: `decision=${riskBundle.riskState.decision}` });
    if (agentOps) toolTrace.push({ tool: "agents.inspect", citation: "Agent Ops", summary: `${agentOps.proposals.length} proposals, ${agentOps.queue.queued} queued` });
    if (journal) toolTrace.push({ tool: "journal.read", citation: "Journal", summary: `${journal.open.length} open, ${journal.activeAlerts.length} alerts` });

    // Tool: Backtest replay
    let backtest: BacktestSnapshot | undefined;
    if (intent.needsBacktest && market.candles.length > 80) {
      const strat =
        intent.backtestStrategy ??
        (analysis.playbook.name.includes("VWAP") ? "vwap" : analysis.playbook.name.includes("Range") ? "fade" : "ema");
      const names = { ema: "EMA trend cross", vwap: "VWAP reclaim", fade: "RSI mean-reversion" } as const;
      const bt = runBacktest(market.candles, strat, 1, 1.8, "both", 36, targetSymbol);
      backtest = {
        strategy: strat,
        name: names[strat],
        count: bt.stats.count,
        winRate: bt.stats.winRate,
        netR: bt.stats.netR,
        grossR: bt.stats.grossR,
        expectancy: bt.stats.expectancy,
        profitFactor: bt.stats.profitFactor,
        maxDd: bt.stats.maxDd,
        avgCostR: bt.stats.avgCostR,
      };
      toolTrace.push({ tool: "backtest.replay", citation: "Backtest", summary: `${strat} · ${bt.stats.count} trades` });
    }

    // ---- Step 3: Resolve F.R.I.D.A.Y. synthesis & actions ----
    const resolved = resolveAssistantTurn({
      raw: prompt,
      intent,
      analysis,
      feed,
      mtf,
      activeSymbol,
      activeTf,
      account,
      riskPct,
      style,
      scan,
      comparisons,
      journal,
      backtest,
      riskState: riskBundle.riskState ?? agentOps?.risk ?? null,
      tradeGuard: riskBundle.tradeGuard ?? null,
      agentOps,
      usdjpyPrice,
    });

    const configured = activeProvider();
    let finalText = resolved.text;
    let finalSpeech = resolved.speech;
    let usedProvider: AssistantProvider = "engine";

    // Never let LLM rewrite Agent Ops coordinator status (keeps deterministic audit wording intact) or command-only confirmations
    if (!resolved.isCommandOnly && !intent.needsAgentOps && configured !== "engine") {
      const { series, ...snapshot } = analysis;
      void series;
      const refined = await maybeRefineWithLlm(
        configured,
        prompt,
        style,
        {
          analysis: snapshot,
          feed,
          mtf,
          account,
          riskPct,
          riskGuard: riskBundle.riskState,
          scan: scan?.slice(0, 5),
          comparisons: comparisons?.map((c) => ({
            symbol: c.symbol, label: c.label, source: c.source, bias: c.analysis.bias,
            grade: c.analysis.grade, confidence: c.analysis.confidence, rr2: c.analysis.plan.rr2, htfAgree: c.htfAgree,
          })),
          journal,
          backtest,
          executedActions: resolved.actionLabels,
        },
        resolved.text,
      );
      finalText = refined.text;
      finalSpeech = toSpokenText(refined.text);
      usedProvider = refined.used;
    }

    // ---- Step 4: Persist transcript (zero DB schema changes) ----
    let userMessage: VoiceMessageItem | null = null;
    let assistantMessage: VoiceMessageItem | null = null;
    if (persist) {
      try {
        const [uRow, aRow] = await db
          .insert(voiceMessages)
          .values([
            {
              role: "user",
              text: prompt,
              speech: "",
              source,
              symbol: activeSymbol,
              timeframe: activeTf,
              actionsJson: "[]",
            },
            {
              role: "assistant",
              text: finalText.slice(0, 2000),
              speech: finalSpeech.slice(0, 2400),
              source,
              symbol: targetSymbol,
              timeframe: targetTf,
              actionsJson: encodeActionsMeta(resolved.actionLabels, resolved.citations),
            },
          ])
          .returning();
        userMessage = serializeRow(uRow);
        assistantMessage = serializeRow(aRow);
      } catch {
        // Keep responding even if history persistence fails
      }
    }

    return NextResponse.json({
      reply: finalText,
      speech: finalSpeech,
      actions: resolved.actions,
      actionLabels: resolved.actionLabels,
      citations: resolved.citations,
      toolTrace,
      pendingConfirmation: resolved.pendingConfirmation,
      provider: usedProvider,
      configuredProvider: configured,
      symbol: targetSymbol,
      timeframe: targetTf,
      userMessage,
      assistantMessage,
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Assistant could not read the live feed." },
      { status: 500 },
    );
  }
}

export async function DELETE() {
  try {
    await db.delete(voiceMessages);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Failed to clear voice log." }, { status: 500 });
  }
}
