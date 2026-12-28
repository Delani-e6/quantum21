/**
 * Behavioral learning from the trader's OWN closed trades.
 * Deterministic and auditable: every finding shows its sample size, averages and a t-statistic.
 * It re-derives from the journal each time, so it "learns" as new trades are logged and
 * un-learns a habit once the data stops supporting it.
 */
export type JTrade = {
  id: number; symbol: string; side: string; entry: number; stop: number; target: number;
  riskAmount: number; exitPrice: number | null; pnl: number | null; rMultiple: number | null;
  grade: string; createdAt: Date | string; closedAt: Date | string | null;
};
export type PatternId = "revenge" | "size_creep" | "low_grade" | "symbol" | "session" | "cut_winners" | "stop_slippage";
export type Finding = {
  id: PatternId; key: string; title: string; n: number; avgR: number; baselineAvgR: number | null;
  lostR: number; confidence: "tentative" | "established"; evidence: string; correction: string;
};

const MIN_N = 5;
const REVENGE_MIN = 15;
const GOOD_GRADES = new Set(["A+", "A", "B"]);
const ts = (d: Date | string) => new Date(d).getTime();
const mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / a.length;
const variance = (a: number[]) => { const m = mean(a); return a.length > 1 ? a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1) : 0; };
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0; };
const r2 = (x: number) => Math.round(x * 100) / 100;
export const sessionOf = (d: Date | string) => { const h = new Date(d).getUTCHours(); return h < 8 ? "Asia (00–08 UTC)" : h < 16 ? "London (08–16 UTC)" : "New York (16–24 UTC)"; };

function welchT(g: number[], rest: number[]): number | null {
  if (g.length < 2 || rest.length < 3) return null;
  const se = Math.sqrt(variance(g) / g.length + variance(rest) / rest.length);
  return se > 0 ? (mean(g) - mean(rest)) / se : null;
}

type Enriched = JTrade & { r: number; prevLoss: boolean; gapMin: number | null };
function enrich(trades: JTrade[]): Enriched[] {
  const closed = trades.filter((t) => t.closedAt && t.rMultiple !== null && t.pnl !== null).sort((a, b) => ts(a.closedAt!) - ts(b.closedAt!));
  return closed.map((t) => {
    const prev = [...closed].reverse().find((p) => p.id !== t.id && ts(p.closedAt!) <= ts(t.createdAt));
    return { ...t, r: t.rMultiple!, prevLoss: !!prev && (prev.pnl ?? 0) < 0, gapMin: prev ? (ts(t.createdAt) - ts(prev.closedAt!)) / 60000 : null };
  });
}

function compare(id: PatternId, key: string, title: string, group: Enriched[], rest: Enriched[], correction: (g: number, b: number | null) => string): Finding | null {
  if (group.length < MIN_N) return null;
  const gR = group.map((t) => t.r), rR = rest.map((t) => t.r);
  const g = mean(gR), b = rR.length ? mean(rR) : null;
  const t = welchT(gR, rR);
  if (g >= 0) return null; // only flag habits that actually lose money
  if (b !== null && g - b > -0.5) return null; // and are materially worse than the rest
  if (t !== null && t > -1.2) return null; // and not plausibly noise
  const established = group.length >= 15 && t !== null && t <= -2;
  return {
    id, key, title, n: group.length, avgR: r2(g), baselineAvgR: b === null ? null : r2(b), lostR: r2(-g * group.length),
    confidence: established ? "established" : "tentative",
    evidence: `${group.length} trades averaged ${r2(g)}R${b === null ? "" : ` vs ${r2(b)}R for your other trades`}${t === null ? "" : ` (t=${r2(t)})`}`,
    correction: correction(g, b),
  };
}

export function analyzeBehavior(trades: JTrade[]): { findings: Finding[]; closed: number } {
  const all = enrich(trades);
  const out: (Finding | null)[] = [];
  const split = (pred: (t: Enriched) => boolean) => ({ g: all.filter(pred), rest: all.filter((t) => !pred(t)) });

  let s = split((t) => t.prevLoss && t.gapMin !== null && t.gapMin <= REVENGE_MIN);
  out.push(compare("revenge", "revenge", `Re-entering within ${REVENGE_MIN} min of a loss`, s.g, s.rest,
    () => `After a loss, step away for at least ${REVENGE_MIN} minutes and re-read your plan before the next entry.`));

  const med = median(all.map((t) => t.riskAmount).filter((x) => x > 0));
  s = split((t) => t.prevLoss && med > 0 && t.riskAmount > med * 1.25);
  out.push(compare("size_creep", "size_creep", "Sizing up after a loss", s.g, s.rest,
    () => `After a loss, keep risk at or below your normal size (median ${r2(med)}). Never size up to win it back.`));

  s = split((t) => !GOOD_GRADES.has(t.grade));
  out.push(compare("low_grade", "low_grade", "Taking C-grade or ungraded setups", s.g, s.rest,
    () => `Only take A+, A or B setups. Anything lower has lost money for you.`));

  for (const sym of new Set(all.map((t) => t.symbol))) {
    s = split((t) => t.symbol === sym);
    out.push(compare("symbol", `symbol:${sym}`, `Trading ${sym}`, s.g, s.rest, () => `${sym} keeps costing you. Pause it or cut size until you review those trades.`));
  }
  for (const ses of new Set(all.map((t) => sessionOf(t.createdAt)))) {
    s = split((t) => sessionOf(t.createdAt) === ses);
    out.push(compare("session", `session:${ses}`, `Trading the ${ses} session`, s.g, s.rest, () => `Your results in this session are poor. Skip it or trade smaller.`));
  }

  const wins = all.filter((t) => (t.pnl ?? 0) > 0 && Math.abs(t.entry - t.stop) > 0);
  if (wins.length >= MIN_N) {
    const caps = wins.map((t) => t.r / (Math.abs(t.target - t.entry) / Math.abs(t.entry - t.stop)));
    const cap = mean(caps);
    if (cap < 0.5) out.push({ id: "cut_winners", key: "cut_winners", title: "Cutting winners early", n: wins.length, avgR: r2(mean(wins.map((t) => t.r))), baselineAvgR: null, lostR: r2(wins.reduce((a, t, i) => a + Math.max(0, (Math.abs(t.target - t.entry) / Math.abs(t.entry - t.stop)) - t.r), 0)),
      confidence: wins.length >= 15 ? "established" : "tentative", evidence: `Winners captured on average ${Math.round(cap * 100)}% of the planned reward (${wins.length} wins)`,
      correction: "Either trust the target or plan a smaller one. Don't plan 2R and take 0.6R by hand." });
  }
  const losses = all.filter((t) => (t.pnl ?? 0) < 0);
  const slipped = losses.filter((t) => t.r <= -1.3);
  if (slipped.length >= 3 && slipped.length / Math.max(1, losses.length) >= 0.25) out.push({ id: "stop_slippage", key: "stop_slippage", title: "Losses beyond the stop", n: slipped.length, avgR: r2(mean(slipped.map((t) => t.r))), baselineAvgR: -1, lostR: r2(slipped.reduce((a, t) => a + (-1 - t.r), 0)), confidence: slipped.length >= 6 ? "established" : "tentative",
    evidence: `${slipped.length} of ${losses.length} losses ran past -1.3R`, correction: "Use hard stop orders and never move a stop further away." });

  return { findings: out.filter((f): f is Finding => !!f).sort((a, b) => b.lostR - a.lostR), closed: all.length };
}

/** Cautions to show/log at the moment the trader is about to open a trade. */
export function preTradeWarnings(trades: JTrade[], ctx: { symbol: string; grade?: string; riskAmount?: number; now?: Date }): string[] {
  const { findings } = analyzeBehavior(trades);
  if (!findings.length) return [];
  const now = (ctx.now ?? new Date()).getTime();
  const closed = enrich(trades);
  const last = closed[closed.length - 1];
  const by = (k: string) => findings.find((f) => f.key === k);
  const w: string[] = [];
  const lastLossMin = last && (last.pnl ?? 0) < 0 ? (now - ts(last.closedAt!)) / 60000 : null;
  const rev = by("revenge");
  if (rev && lastLossMin !== null && lastLossMin <= REVENGE_MIN) w.push(`Pattern: your last trade lost ${Math.round(lastLossMin)} min ago. ${rev.evidence}. ${rev.correction}`);
  const sc = by("size_creep"), med = median(closed.map((t) => t.riskAmount).filter((x) => x > 0));
  if (sc && lastLossMin !== null && ctx.riskAmount && med > 0 && ctx.riskAmount > med * 1.25) w.push(`Pattern: risk ${r2(ctx.riskAmount)} is above your usual ${r2(med)} straight after a loss. ${sc.evidence}. ${sc.correction}`);
  const lg = by("low_grade");
  if (lg && ctx.grade !== undefined && !GOOD_GRADES.has(ctx.grade)) w.push(`Pattern: this is a ${ctx.grade} setup. ${lg.evidence}. ${lg.correction}`);
  const sy = by(`symbol:${ctx.symbol}`);
  if (sy) w.push(`Pattern: ${sy.evidence}. ${sy.correction}`);
  const se = by(`session:${sessionOf(new Date(now))}`);
  if (se) w.push(`Pattern: ${se.evidence}. ${se.correction}`);
  return w;
}
