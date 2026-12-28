import crypto from "node:crypto";
import { pool } from "@/db";
import { AgentJobRow, asObject, enqueueJob, logEvent, updateAgentConfig } from "./db";
import { instrument } from "@/lib/engine";
import { AgentConfig, BASE_RULE_PARAMS, LessonFailureCode, StrategyKind, StrategyRules } from "./types";

export type SearchProvider = "tavily" | "brave" | "none";

export function activeSearchProvider(): SearchProvider {
  if (process.env.TAVILY_API_KEY) return "tavily";
  if (process.env.BRAVE_SEARCH_API_KEY) return "brave";
  return "none";
}

const DEFAULT_ALLOWED = [
  "babypips.com",
  "investopedia.com",
  "tradingview.com",
  "stockcharts.com",
  "quantconnect.com",
  "corporatefinanceinstitute.com",
  "school.stockcharts.com",
];
const DEFAULT_BLOCKED = ["pinterest.com", "quora.com", "tiktok.com", "facebook.com", "youtube.com"];

function envList(name: string): string[] | null {
  const raw = process.env[name];
  if (!raw) return null;
  const list = raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return list.length ? list : null;
}

export function researchDomainPolicy() {
  return {
    allowed: envList("AGENT_RESEARCH_ALLOWED_DOMAINS") ?? DEFAULT_ALLOWED,
    blocked: envList("AGENT_RESEARCH_BLOCKED_DOMAINS") ?? DEFAULT_BLOCKED,
  };
}

export function isAllowedResearchUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    const { allowed, blocked } = researchDomainPolicy();
    if (blocked.some((d) => host === d || host.endsWith(`.${d}`))) return false;
    return allowed.some((d) => host === d || host.endsWith(`.${d}`));
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Curated deterministic strategy library (used when no search API is configured,
// and as the rule template that web findings are mapped onto).
// ---------------------------------------------------------------------------
export type StrategySeed = {
  key: string;
  name: string;
  summary: string;
  assetScope: string[];
  timeframe: string;
  rules: StrategyRules;
  sourceUrls: string[];
  tags: string[];
};

const P = (o: Partial<StrategyRules["params"]>): StrategyRules["params"] => ({ ...BASE_RULE_PARAMS, ...o });

export const RESEARCH_LIBRARY: StrategySeed[] = [
  {
    key: "ema-stack-majors-1h",
    name: "EMA stack pullback — majors 1H",
    summary:
      "A 9/21 EMA cross is only taken when price holds above the 50 EMA, above session VWAP and RSI sits in the 47–76 momentum band, with ADX ≥ 14 and an ATR stop. The thesis is trend continuation after a pullback on higher timeframes, where costs are small relative to the ATR and whipsaw is lower.",
    assetScope: ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT"],
    timeframe: "1h",
    rules: { strategy: "ema_cross", direction: "both", params: P({ stopAtr: 1.6, targetR: 2.4, minAdx: 14, maxHoldBars: 36, rsiLongMin: 47, rsiLongMax: 76 }) },
    sourceUrls: ["https://www.babypips.com/learn/forex/moving-average", "https://www.investopedia.com/terms/e/ema.asp"],
    tags: ["trend", "ema", "pullback"],
  },
  {
    key: "vwap-reclaim-majors-1h",
    name: "VWAP reclaim with trend filter — majors 1H",
    summary:
      "Long when price closes back above session VWAP while above the 50 EMA, RSI above 45 and volume at least 0.9× average; short mirrored. Owning the session's average traded price is the thesis — the level is both the trigger and the invalidation reference.",
    assetScope: ["BTCUSDT", "ETHUSDT", "SOLUSDT"],
    timeframe: "1h",
    rules: { strategy: "vwap_reclaim", direction: "both", params: P({ stopAtr: 1.5, targetR: 2.2, minAdx: 12, minVolumeRatio: 0.9, maxHoldBars: 36 }) },
    sourceUrls: ["https://www.investopedia.com/terms/v/vwap.asp", "https://school.stockcharts.com/doku.php?id=technical_indicators:vwap"],
    tags: ["vwap", "intraday", "volume"],
  },
  {
    key: "ema-momentum-majors-15m",
    name: "EMA 9/21 momentum scalp — majors 15m",
    summary:
      "Faster 15m variant: 9/21 cross with the 50 EMA bias, VWAP agreement and RSI 47–74, capped at 48 bars of holding time. More signals than the 1H version, higher cost drag relative to ATR.",
    assetScope: ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT"],
    timeframe: "15m",
    rules: { strategy: "ema_cross", direction: "both", params: P({ stopAtr: 1.5, targetR: 2.2, minAdx: 16, maxHoldBars: 48 }) },
    sourceUrls: ["https://www.tradingview.com/support/solutions/43000593222-moving-average/"],
    tags: ["trend", "ema", "scalp"],
  },
  {
    key: "breakout-highbeta-1h",
    name: "Volatility breakout — high beta 1H",
    summary:
      "A close above the prior 20-bar high with expanding ATR, RSI 52–74 and volume ≥ 1.0× average triggers a momentum continuation entry. Designed for high-beta names where expansion persists.",
    assetScope: ["SOLUSDT", "DOGEUSDT", "AVAXUSDT"],
    timeframe: "1h",
    rules: { strategy: "momentum_breakout", direction: "both", params: P({ stopAtr: 1.7, targetR: 2.4, minAdx: 16, minVolumeRatio: 1, lookbackBars: 20, maxHoldBars: 40 }) },
    sourceUrls: ["https://www.investopedia.com/articles/trading/08/breakout-trading.asp"],
    tags: ["breakout", "momentum", "high-beta"],
  },
  {
    key: "vwap-reclaim-15m",
    name: "VWAP reclaim — majors 15m",
    summary:
      "15m VWAP reclaim with a mild volume requirement and the 50 EMA as a trend filter. Faster feedback than the 1H version but more exposed to fee and slippage drag.",
    assetScope: ["BTCUSDT", "ETHUSDT", "SOLUSDT"],
    timeframe: "15m",
    rules: { strategy: "vwap_reclaim", direction: "both", params: P({ stopAtr: 1.5, targetR: 2, minAdx: 12, minVolumeRatio: 1, maxHoldBars: 48 }) },
    sourceUrls: ["https://www.investopedia.com/terms/v/vwap.asp"],
    tags: ["vwap", "scalp"],
  },
  {
    key: "rsi-fade-metals-15m",
    name: "RSI exhaustion fade — metals & majors 15m",
    summary:
      "Fades Bollinger-edge exhaustion when RSI turns back through 35/65, restricted to lower-ADX conditions where mean reversion usually has the better hand. Small targets, tighter stop.",
    assetScope: ["PAXGUSDT", "ADAUSDT", "LINKUSDT"],
    timeframe: "15m",
    rules: { strategy: "rsi_fade", direction: "both", params: P({ stopAtr: 1.4, targetR: 1.8, minAdx: 0, maxAdx: 30, minRsiTurn: 35, requireVwapSide: false, maxHoldBars: 32 }) },
    sourceUrls: ["https://www.investopedia.com/terms/m/meanreversion.asp", "https://www.investopedia.com/terms/r/rsi.asp"],
    tags: ["mean-reversion", "rsi", "range"],
  },
  {
    key: "ema-no-vwap-veto-15m",
    name: "EMA pullback, no VWAP veto — majors 15m",
    summary:
      "Same 9/21 structure thesis but VWAP agreement is relaxed and the stop is wider (1.8 ATR) with a 2.6R target. Tests whether the VWAP filter helps or merely reduces sample size.",
    assetScope: ["BTCUSDT", "ETHUSDT", "SOLUSDT"],
    timeframe: "15m",
    rules: { strategy: "ema_cross", direction: "both", params: P({ stopAtr: 1.8, targetR: 2.6, minAdx: 14, requireVwapSide: false, maxHoldBars: 64 }) },
    sourceUrls: ["https://www.investopedia.com/terms/e/ema.asp"],
    tags: ["trend", "ablation"],
  },
  {
    key: "breakout-15m-tight",
    name: "Tight-stop breakout — majors 15m",
    summary:
      "Prior-20-bar breakout with volume ≥ 1.1× average and a 1.5 ATR stop for a 2.2R target. Trains the scanner on whether tight scalping stops survive real noise after costs.",
    assetScope: ["BTCUSDT", "ETHUSDT", "SOLUSDT"],
    timeframe: "15m",
    rules: { strategy: "momentum_breakout", direction: "both", params: P({ stopAtr: 1.5, targetR: 2.2, minAdx: 20, minVolumeRatio: 1.1, lookbackBars: 20, maxHoldBars: 48 }) },
    sourceUrls: ["https://www.investopedia.com/articles/trading/08/breakout-trading.asp"],
    tags: ["breakout", "scalp"],
  },
];

/** Coerces stored/LLM rules_json into a safe, complete StrategyRules object. */
export function normalizeRules(raw: unknown): StrategyRules {
  const o = asObject(raw);
  const rawParams = asObject(o.params);
  const allowed: StrategyKind[] = ["ema_cross", "vwap_reclaim", "rsi_fade", "momentum_breakout"];
  const strategy = allowed.includes(o.strategy as StrategyKind) ? (o.strategy as StrategyKind) : "ema_cross";
  const direction = o.direction === "long" || o.direction === "short" ? o.direction : "both";
  const params: Record<string, number | boolean> = { ...BASE_RULE_PARAMS };
  (Object.keys(BASE_RULE_PARAMS) as (keyof StrategyRules["params"])[]).forEach((k) => {
    const v = rawParams[k];
    if (typeof v === "number" && isFinite(v)) params[k] = v;
    else if (typeof v === "boolean") params[k] = v;
  });
  return {
    strategy,
    direction,
    params: params as unknown as StrategyRules["params"],
    thesis: typeof o.thesis === "string" ? o.thesis : undefined,
    mutation_rationale: typeof o.mutation_rationale === "string" ? o.mutation_rationale : undefined,
  };
}

export function fingerprintRules(rules: StrategyRules, timeframe: string, symbols: string[]): string {
  const p = rules.params;
  const base: Record<string, unknown> = { strategy: rules.strategy, direction: rules.direction, timeframe, symbols: [...symbols].sort() };
  Object.keys(p).sort().forEach((k) => {
    const v = (p as Record<string, unknown>)[k];
    base[k] = typeof v === "number" ? Number(v.toFixed(3)) : v;
  });
  return crypto.createHash("sha1").update(JSON.stringify(base)).digest("hex").slice(0, 32);
}

// ---------------------------------------------------------------------------
// Optional web search (Tavily / Brave). Skipped cleanly when keys are absent.
// ---------------------------------------------------------------------------
type SearchResult = { title: string; url: string; snippet: string };

async function searchWeb(query: string, max = 6): Promise<{ provider: SearchProvider; results: SearchResult[]; error?: string }> {
  const provider = activeSearchProvider();
  if (provider === "none") return { provider, results: [] };
  try {
    if (provider === "tavily") {
      const res = await fetch("https://api.tavily.com/search", {
        method: "POST",
        signal: AbortSignal.timeout(7000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ api_key: process.env.TAVILY_API_KEY, query, max_results: max, search_depth: "basic" }),
      });
      if (!res.ok) return { provider, results: [], error: `Tavily HTTP ${res.status}` };
      const data = await res.json();
      const results = (Array.isArray(data?.results) ? data.results : []).map((r: Record<string, unknown>) => ({
        title: String(r.title ?? ""), url: String(r.url ?? ""), snippet: String(r.content ?? r.snippet ?? ""),
      }));
      return { provider, results: results.filter((r: SearchResult) => r.url) };
    }
    const res = await fetch(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${max}`, {
      signal: AbortSignal.timeout(7000),
      headers: { Accept: "application/json", "X-Subscription-Token": process.env.BRAVE_SEARCH_API_KEY ?? "" },
    });
    if (!res.ok) return { provider, results: [], error: `Brave HTTP ${res.status}` };
    const data = await res.json();
    const rows = Array.isArray(data?.web?.results) ? data.web.results : [];
    const results = rows.map((r: Record<string, unknown>) => ({
      title: String(r.title ?? ""), url: String(r.url ?? ""), snippet: String(r.description ?? ""),
    }));
    return { provider, results: results.filter((r: SearchResult) => r.url) };
  } catch (err) {
    return { provider, results: [], error: err instanceof Error ? err.message : "search error" };
  }
}

function kindFromText(text: string): StrategyKind {
  const t = text.toLowerCase();
  if (/vwap/.test(t)) return "vwap_reclaim";
  if (/breakout|break out|momentum|donchian|channel/.test(t)) return "momentum_breakout";
  if (/rsi|mean[\s-]*revers|fade|bollinger|range/.test(t)) return "rsi_fade";
  return "ema_cross";
}

function timeframeFromText(text: string, fallback: string): string {
  const t = text.toLowerCase();
  if (/\b1\s*h(our)?\b|hourly|60\s*min/.test(t)) return "1h";
  if (/\b4\s*h(our)?\b/.test(t)) return "4h";
  if (/\b15\s*m(in)?\b/.test(t)) return "15m";
  if (/\b5\s*m(in)?\b/.test(t)) return "5m";
  return fallback;
}

export type ResearchCandidate = {
  name: string;
  summary: string;
  assetScope: string[];
  timeframe: string;
  rules: StrategyRules;
  sourceUrls: string[];
  origin: "research" | "research_web" | "mutation";
  parentStrategyId: number | null;
  tags: string[];
};

function seedToCandidate(seed: StrategySeed): ResearchCandidate {
  return {
    name: seed.name,
    summary: seed.summary,
    assetScope: seed.assetScope,
    timeframe: seed.timeframe,
    rules: seed.rules,
    sourceUrls: seed.sourceUrls,
    origin: "research",
    parentStrategyId: null,
    tags: seed.tags,
  };
}

/** Turns an allow-listed web finding into a structured hypothesis using the closest template. */
function findingToCandidate(r: SearchResult, provider: SearchProvider): ResearchCandidate {
  const blob = `${r.title} ${r.snippet}`;
  const kind = kindFromText(blob);
  const base = RESEARCH_LIBRARY.find((s) => s.rules.strategy === kind) ?? RESEARCH_LIBRARY[0];
  const tf = timeframeFromText(blob, base.timeframe);
  return {
    name: `${r.title.slice(0, 70) || "Web finding"} — ${kind.replace("_", " ")}`,
    summary: `Sourced from ${provider === "tavily" ? "Tavily" : "Brave"} search. Finding: “${r.snippet.slice(0, 260).trim() || r.title}”. Mapped onto TALON's ${kind.replace("_", " ")} template and evaluated with the standard fee/slippage assumptions before any promotion.`,
    assetScope: base.assetScope,
    timeframe: tf,
    rules: { ...base.rules, thesis: r.snippet.slice(0, 400) },
    sourceUrls: [r.url],
    origin: "research_web",
    parentStrategyId: null,
    tags: ["web", kind],
  };
}

type ProposalRowDb = { id: number; name: string; asset_scope: string; timeframe: string; rules_json: unknown; status: string; parent_strategy_id: number | null };

async function mutationCandidates(cursor: number): Promise<ResearchCandidate[]> {
  const donors = await pool.query<ProposalRowDb>(
    `SELECT p.id, p.name, p.asset_scope, p.timeframe, p.rules_json, p.status, p.parent_strategy_id
     FROM strategy_proposals p
     LEFT JOIN LATERAL (
       SELECT metrics_json FROM backtest_runs r WHERE r.strategy_proposal_id = p.id ORDER BY r.created_at DESC LIMIT 1
     ) b ON true
     WHERE p.status IN ('approved','active','rejected')
     ORDER BY COALESCE((b.metrics_json->>'expectancyR')::double precision, -9) DESC, p.updated_at DESC
     LIMIT 6`,
  );
  const lessons = await pool.query<{
    category: string; symbol: string; regime_tag: string; failure_code: LessonFailureCode;
    root_cause: string; rule_adjustment: string; sample_count: number; confidence: number;
  }>(
    `SELECT category, symbol, regime_tag, failure_code, root_cause, rule_adjustment, sample_count, confidence
     FROM agent_lessons WHERE status = 'active'
     ORDER BY confidence DESC, sample_count DESC, updated_at DESC LIMIT 30`,
  );
  const out: ResearchCandidate[] = [];
  for (const d of donors.rows.slice(0, 2)) {
    const rules = normalizeRules(d.rules_json);
    const symbols = d.asset_scope.split(",").map((s) => s.trim()).filter(Boolean);
    const category = symbols.length ? instrument(symbols[0]).category : "crypto";
    const lesson = lessons.rows.find((l) => l.symbol === "*" || symbols.includes(l.symbol))
      ?? lessons.rows.find((l) => l.category === category);
    const variant = cursor % 2;
    const params = { ...rules.params };
    let label = "";
    let rationale: string;

    if (lesson) {
      const targetSymbol = symbols.find((s) => s === lesson.symbol) ?? symbols[0];
      switch (lesson.failure_code) {
        case "spread_drag":
          params.stopAtr = Math.min(2.8, Number((params.stopAtr * 1.12).toFixed(2)));
          params.targetR = Math.min(4.5, Number((params.targetR + 0.25).toFixed(2)));
          params.minTargetR = Math.max(params.minTargetR, 1.0);
          label = "spread-aware target & stop";
          rationale = `Lesson #${lesson.sample_count} sample(s): spread drag on ${targetSymbol}. Widen risk buffer modestly and require more reward per unit cost; all server gates stay unchanged.`;
          break;
        case "spike_stopout":
          params.maxSignalRangeAtr = Math.min(3.2, Math.max(1.25, Number((params.maxSignalRangeAtr - 0.55).toFixed(2))));
          params.stopAtr = Math.min(2.8, Number((params.stopAtr + 0.15).toFixed(2)));
          label = targetSymbol === "BOOM1000" || targetSymbol === "CRASH1000" || targetSymbol === "BOOM500" || targetSymbol === "CRASH500" ? "spike-filtered synthetic" : "spike-range filter";
          rationale = `Lesson #${lesson.sample_count} sample(s): spike stop-outs on ${targetSymbol}. Reject abnormal entry-bar range/ATR and modestly widen the stop; fresh backtest required.`;
          break;
        case "regime_mismatch":
          params.minAdx = Math.min(42, params.minAdx + 5);
          params.requireVwapSide = true;
          label = "regime-aligned filter";
          rationale = `Lesson #${lesson.sample_count} sample(s): regime mismatch on ${targetSymbol}. Require stronger ADX and VWAP alignment; this is a hypothesis, not an activation.`;
          break;
        case "proxy_flow_divergence":
          params.requireVwapSide = true;
          params.minVolumeRatio = Math.min(2.5, Math.max(0.8, params.minVolumeRatio + 0.2));
          label = "proxy-confirmed filter";
          rationale = `Lesson #${lesson.sample_count} sample(s): CLV proxy-flow divergence on ${targetSymbol}. Increase participation and price-location confirmation; do not fabricate L2.`;
          break;
        case "overfit_fragility":
          params.targetR = Math.min(params.targetR, 2.0);
          params.minAdx = Math.min(42, params.minAdx + 3);
          label = "OOS-robust simpler variant";
          rationale = `Lesson #${lesson.sample_count} sample(s): in-sample / OOS fragility. Reduce parameter freedom and test a simpler variant on fresh out-of-sample candles.`;
          break;
        case "thin_session":
          params.avoidThinSession = true;
          label = "thin-session filter";
          rationale = `Lesson #${lesson.sample_count} sample(s): thin-session slippage on ${targetSymbol}. Test an explicit UTC session filter; no existing risk rule is weakened.`;
          break;
        default:
          params.minAdx = Math.min(42, params.minAdx + (variant === 0 ? 4 : 0));
          params.stopAtr = Math.min(2.8, Number((params.stopAtr * (variant === 0 ? 1.08 : 1)).toFixed(2)));
          label = variant === 0 ? "bounded filter mutation" : "bounded ATR-buffer mutation";
          rationale = `Lesson #${lesson.sample_count} sample(s): ${lesson.failure_code} on ${lesson.symbol}. ${lesson.rule_adjustment} Re-test only.`;
      }
    } else if (variant === 0) {
      params.stopAtr = Math.min(2.8, Number((params.stopAtr * 1.15).toFixed(2)));
      params.targetR = Math.min(4.5, Number((params.targetR * 1.1).toFixed(2)));
      label = "wider stop, further target";
      rationale = "Baseline bounded sensitivity test; no active lesson matched this asset class. This is a hypothesis only.";
    } else {
      params.minAdx = Math.min(42, params.minAdx + 6);
      params.maxHoldBars = Math.min(120, params.maxHoldBars + 12);
      label = "stronger trend filter, longer hold";
      rationale = "Baseline bounded sensitivity test; no active lesson matched this asset class. This is a hypothesis only.";
    }

    const mutationRules = { ...rules, params, mutation_rationale: rationale };
    out.push({
      name: `${d.name.split(" — ")[0]} · ${label}`,
      summary: `Bounded mutation of proposal #${d.id} (${d.status}). Rationale: ${rationale} No source code, live orders, Risk Guard rules, or approval thresholds are modified.`,
      assetScope: symbols,
      timeframe: d.timeframe,
      rules: mutationRules,
      sourceUrls: [],
      origin: "mutation",
      parentStrategyId: d.id,
      tags: ["mutation", label, ...(lesson ? [lesson.failure_code] : [])],
    });
  }
  return out;
}

export type ResearchScanResult = {
  provider: SearchProvider;
  created: ProposalViewLite[];
  deduped: number;
  queuedBacktests: number;
  sourceNote: string;
  searchError?: string;
};

type ProposalViewLite = { id: number; name: string; timeframe: string; assetScope: string };

async function insertProposal(c: ResearchCandidate): Promise<{ inserted: boolean; id: number | null }> {
  const fingerprint = fingerprintRules(c.rules, c.timeframe, c.assetScope);
  const res = await pool.query<{ id: number }>(
    `INSERT INTO strategy_proposals (parent_strategy_id, name, summary, asset_scope, timeframe, rules_json, source_urls_json, status, fingerprint, origin)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, 'proposed', $8, $9)
     ON CONFLICT (fingerprint) DO NOTHING
     RETURNING id`,
    [c.parentStrategyId, c.name.slice(0, 160), c.summary, c.assetScope.join(","), c.timeframe, JSON.stringify(c.rules), JSON.stringify(c.sourceUrls), fingerprint, c.origin],
  );
  return { inserted: res.rows.length > 0, id: res.rows[0]?.id ?? null };
}

/**
 * Research & Strategy agent. Never activates anything: every new or modified
 * proposal is persisted as `proposed` and a backtest job is enqueued for it.
 */
export async function runResearchAgent(job: AgentJobRow, config: AgentConfig): Promise<ResearchScanResult> {
  const force = job.payload_json?.force === true;
  const provider = activeSearchProvider();
  const cursor = config.researchCursor ?? 0;

  // Backpressure: never let research flood the queue or grow the proposal table
  // without bound. A backlog of unvalidated proposals pauses new hypotheses.
  const backlog = await pool.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM strategy_proposals WHERE status IN ('proposed','backtesting')`,
  );
  const total = await pool.query<{ n: string }>(`SELECT count(*)::text AS n FROM strategy_proposals`);
  const pending = Number(backlog.rows[0]?.n ?? 0);
  if (!force && (pending >= 12 || Number(total.rows[0]?.n ?? 0) >= 200)) {
    const note = `Research throttled: ${pending} proposal(s) still awaiting validation (${total.rows[0]?.n ?? 0} total). Backpressure protects the queue.`;
    await updateAgentConfig({ lastResearchAt: new Date() });
    await logEvent("research", "research.throttled", note, { metadata: { pending, total: Number(total.rows[0]?.n ?? 0), provider } });
    return { provider, created: [], deduped: 0, queuedBacktests: 0, sourceNote: note };
  }
  const candidates: ResearchCandidate[] = [];
  let sourceNote = "";
  let searchError: string | undefined;

  if (provider !== "none") {
    const query = "scalping strategy rules VWAP EMA RSI ATR stop loss backtest";
    const search = await searchWeb(query, 6);
    const usable = search.results.filter((r) => isAllowedResearchUrl(r.url));
    if (usable.length) {
      candidates.push(...usable.slice(0, 2).map((r) => findingToCandidate(r, provider)));
      sourceNote = `Web research via ${provider}: ${usable.length} allow-listed result(s) of ${search.results.length}.`;
    } else {
      searchError = search.error ?? "no allow-listed results";
      sourceNote = `Search provider ${provider} returned no allow-listed results (${searchError}); fell back to the deterministic strategy library.`;
    }
  } else {
    sourceNote = "No search API key configured (TAVILY_API_KEY / BRAVE_SEARCH_API_KEY) — using TALON's curated deterministic strategy library.";
  }

  // Rotate through the library so repeated scans propose new hypotheses.
  const libraryCount = provider !== "none" && candidates.length ? 1 : 2;
  for (let k = 0; k < libraryCount; k++) {
    candidates.push(seedToCandidate(RESEARCH_LIBRARY[(cursor + k) % RESEARCH_LIBRARY.length]));
  }

  // Targeted parameter mutations of existing strategies (never straight to active).
  candidates.push(...(await mutationCandidates(cursor)));

  const created: ProposalViewLite[] = [];
  let deduped = 0;
  let queuedBacktests = 0;
  for (const c of candidates) {
    if (!c.assetScope.length) continue;
    const { inserted, id } = await insertProposal(c);
    if (!inserted || !id) {
      deduped += 1;
      continue;
    }
    created.push({ id, name: c.name, timeframe: c.timeframe, assetScope: c.assetScope.join(",") });
    await logEvent("research", "proposal.created", `Proposal #${id} “${c.name}” queued for validation (${c.origin}, ${c.assetScope.join("/")} ${c.timeframe}).`, {
      entityType: "strategy_proposal",
      entityId: id,
      metadata: { origin: c.origin, parentStrategyId: c.parentStrategyId, timeframe: c.timeframe, assetScope: c.assetScope, sourceUrls: c.sourceUrls, tags: c.tags, strategy: c.rules.strategy, params: c.rules.params },
    });
    await enqueueJob({ type: "backtest.run", payload: { proposalId: id, dataSource: "auto" } });
    queuedBacktests += 1;
  }

  await updateAgentConfig({ researchCursor: cursor + 1, lastResearchAt: new Date(), });
  if (!force && provider === "none") {
    await logEvent("research", "research.fallback_library", sourceNote, { metadata: { provider, allowList: researchDomainPolicy().allowed } });
  }
  await logEvent(
    "research",
    "research.scan_completed",
    `Research scan complete: ${created.length} new proposal(s), ${deduped} duplicate(s) skipped, ${queuedBacktests} backtest job(s) queued. ${sourceNote}`,
    { metadata: { provider, created: created.map((c) => c.id), deduped, queuedBacktests, sourceNote, searchError } },
  );

  return { provider, created, deduped, queuedBacktests, sourceNote, searchError };
}
