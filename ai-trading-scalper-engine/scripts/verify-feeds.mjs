#!/usr/bin/env node
// TALON market feed verification — asserts that every market resolves to a REAL live venue
// (BINANCE / DERIV / YAHOO) and never silently falls back to simulation.
//
//   node scripts/verify-feeds.mjs
//
// Requires the app to be running (npm run build && npm run start, or a deployed URL):
//   TALON_BASE_URL=https://your-app node scripts/verify-feeds.mjs

const BASE = (process.env.TALON_BASE_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
const TIMEFRAMES = ["1m", "3m", "5m", "15m", "1h", "4h"];
let failures = 0;

function check(name, cond, detail = "") {
  if (cond) console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ""}`);
  else {
    failures += 1;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

async function get(path, timeoutMs = 60000) {
  const res = await fetch(`${BASE}${path}`, { signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

const main = async () => {
  console.log(`\nTALON feed verification → ${BASE}\n`);

  console.log("A. Tickers — every market must carry a real feed source");
  const t0 = Date.now();
  const { status, json: tJson } = await get("/api/market?mode=tickers");
  const tickers = tJson.tickers || [];
  check("GET /api/market?mode=tickers responds", status === 200 && tickers.length > 0, `HTTP ${status}, ${tickers.length} markets, ${Date.now() - t0}ms`);
  const sources = Array.from(new Set(tickers.map((t) => t.source)));
  console.log(`     sources: ${sources.join(", ")} | categories: ${JSON.stringify(tickers.reduce((a, t) => ((a[t.category] = (a[t.category] || 0) + 1), a), {}))}`);
  const simTickers = tickers.filter((t) => t.source === "SIM");
  check("0 markets on simulation fallback", simTickers.length === 0, simTickers.length ? simTickers.map((t) => `${t.symbol}:${t.source}`).join(", ") : "all live");
  check("allLive flag true", tJson.allLive === true);
  for (const src of ["BINANCE", "DERIV", "YAHOO"]) {
    const n = tickers.filter((t) => t.source === src).length;
    check(`has ${src} markets`, n > 0, `${n} markets`);
  }
  for (const t of tickers) {
    const age = t.lastCandleAgeSec ?? 999999;
    const ok = t.source !== "SIM" && age < 3 * 15 * 60;
    if (!ok) check(`market ${t.symbol}`, false, `${t.source} age=${age}s`);
  }
  check("all tickers have fresh candles (< 45 min)", tickers.every((t) => (t.lastCandleAgeSec ?? 999999) < 45 * 60), `max age ${Math.max(...tickers.map((t) => t.lastCandleAgeSec ?? 0))}s`);

  console.log("\nB. Per-market candles + provider routing (all timeframes)");
  const symbols = tickers.map((t) => t.symbol);
  let liveCount = 0;
  const failuresDetail = [];
  // Pace the sweep: the public Deriv feed rate-limits bursts, so exercise steady-state load
  // (this matches real usage where the desk holds one market at a time).
  const pace = () => new Promise((r) => setTimeout(r, 55));
  for (const sym of symbols) {
    for (const tf of TIMEFRAMES) {
      await pace();
      const r = await get(`/api/market?symbol=${sym}&interval=${tf}&limit=320`);
      const d = r.json;
      const last = d.candles?.[d.candles.length - 1];
      const ageSec = last ? Math.round((Date.now() - last.t) / 1000) : NaN;
      const maxAge = tf === "4h" ? 17 * 3600 : tf === "1h" ? 5 * 3600 : tf === "15m" ? 3 * 3600 : 20 * 60;
      const ok = r.status === 200 && d.source !== "SIM" && Array.isArray(d.candles) && d.candles.length >= 120 && ageSec < maxAge;
      if (!ok) failuresDetail.push(`${sym} ${tf}: source=${d.source} n=${d.candles?.length} age=${ageSec}s status=${r.status}`);
      if (tf === "5m" && d.source !== "SIM") liveCount += 1;
    }
  }
  check("every market × timeframe resolves to a live venue with >=120 candles", failuresDetail.length === 0, failuresDetail.slice(0, 6).join(" | ") || `${symbols.length} markets × ${TIMEFRAMES.length} timeframes`);
  check("live 5m feeds for all markets", liveCount === symbols.length, `${liveCount}/${symbols.length}`);

  console.log("\nC. Feed-specific contracts");
  const btc = (await get("/api/market?symbol=BTCUSDT&interval=5m&limit=320")).json;
  check("Binance market returns L2 book + taker flow", btc.source === "BINANCE" && !!btc.book?.bids?.length && btc.flowMode === "taker", `flow=${btc.flowMode} book=${!!btc.book}`);
  for (const sym of ["R_75", "1HZ75V", "BOOM1000", "CRASH500", "stpRNG", "EURUSD", "USDJPY", "US30", "NAS100", "SPX500", "XAGUSD"]) {
    const d = (await get(`/api/market?symbol=${sym}&interval=5m&limit=320`)).json;
    check(`${sym} on DERIV with proxy flow (no spoofed book)`, d.source === "DERIV" && d.book === null && d.flowMode === "proxy", `src=${d.source} flow=${d.flowMode}`);
  }
  const oil = (await get("/api/market?symbol=USOIL&interval=5m&limit=320")).json;
  check("USOIL on YAHOO (WTI primary feed)", oil.source === "YAHOO" && Array.isArray(oil.candles) && oil.candles.length >= 120, `src=${oil.source} age=${oil.lastCandleAgeSec}s`);
  const alias = (await get("/api/market?symbol=frxEURUSD&interval=5m")).json;
  check("Deriv feed alias resolves (frxEURUSD → EURUSD)", alias.symbol === "EURUSD" && alias.source === "DERIV");
  const paxg = (await get("/api/market?symbol=PAXGUSDT&interval=5m")).json;
  check("XAU/USD (PAXG) live on BINANCE", paxg.source === "BINANCE" && paxg.symbol === "PAXGUSDT");

  console.log("\nD. Scanner, MTF & regime use live feeds");
  for (const cat of ["all", "crypto", "deriv", "forex", "indices"]) {
    const d = (await get(`/api/market?mode=scan&interval=5m&category=${cat}`)).json;
    const sims = (d.rows || []).filter((r) => r.source === "SIM");
    check(`scanner ${cat}: live rows`, sims.length === 0 && (d.rows || []).length > 0, `${(d.rows || []).length} rows, sources ${d.sources?.join("+")}`);
  }
  const mtf = (await get("/api/market?mode=mtf&symbol=EURUSD")).json;
  check("MTF matrix live for EURUSD", (mtf.rows || []).every((r) => r.source !== "SIM"), (mtf.rows || []).map((r) => `${r.timeframe}:${r.source}`).join(" "));

  await get("/api/agents/jobs", 5000).catch(() => {});
  const job = await fetch(`${BASE}/api/agents/jobs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "market_regime.scan", payload: { category: "all" } }) }).then((r) => r.json()).catch(() => ({}));
  await fetch(`${BASE}/api/agents/tick`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ max: 4, force: true }) }).catch(() => {});
  const st = (await get("/api/agents/status")).json;
  const regime = st.regime;
  const regimeSources = Array.from(new Set((regime?.instruments || []).map((i) => i.source)));
  check("regime scan covers every market with live sources", !!regime && regime.instruments.length === symbols.length && !regimeSources.includes("SIM"), `${regime?.instruments?.length || 0} instruments, sources ${regimeSources.join("+")}`);

  console.log("\nE. Voice assistant works on live non-crypto markets");
  for (const prompt of ["Switch to Volatility 75", "Open EUR/USD 5m", "Scan Deriv markets", "Check gold on the 1 hour"]) {
    const d = await fetch(`${BASE}/api/assistant`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prompt, persist: false, source: "voice" }) }).then((r) => r.json());
    check(`voice: ${prompt}`, typeof d.reply === "string" && d.reply.length > 20 && /[0-9]/.test(d.reply), `${d.symbol} · ${d.reply.slice(0, 70)}…`);
  }

  console.log(`\n${failures === 0 ? "ALL FEED CHECKS PASSED" : `${failures} CHECK(S) FAILED`}\n`);
  process.exit(failures ? 1 : 0);
};

main().catch((e) => {
  console.error("Feed verification failed to run:", e);
  process.exit(2);
});
