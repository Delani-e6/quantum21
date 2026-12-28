# Changes in this version

1. Real data only. If every venue is down the API returns an error instead of simulated prices.
   Set TALON_ALLOW_SIM=1 to opt back in to the simulator (demos/tests only).
2. Access gate + rate limits (src/proxy.ts). Set TALON_ACCESS_TOKEN to password-protect the app.
3. Signal calibration (src/lib/calibration.ts, /api/calibration): walk-forward hit rate and average R per
   grade, shown under the grade badge. Treat samples under 30 fills as noise.
4. Correlation guard (src/lib/correlation.ts, src/lib/agents/risk.ts): same-direction trades on a shared
   factor (crypto, metals, equities, FX currency) warn, and veto above 2x the per-trade risk limit.
5. Telegram price alerts that fire with the browser closed (src/lib/alert-watcher.ts, /api/notify).
6. Feed health panel (header "Feeds" button, /api/feeds) with a live "Test now" probe.

7. Learning from your own mistakes (src/lib/behavior.ts, /api/behavior, Journal card): detects re-entering
   within 15 min of a loss, sizing up after a loss, C-grade/ungraded setups, losing symbols and sessions,
   cutting winners early, and losses past the stop. Needs a minimum of 10 closed trades, every finding shows its
   sample size and t-statistic, and "established" needs n>=15 and |t|>=2. The Risk Guard shows a caution
   when a new trade repeats a flagged habit (cautions only; it never blocks).

Not done yet: spoken (voice) delivery of these warnings.
Not verified in the build sandbox (no internet, no Postgres): live venue data, database-backed paths.
Run `node scripts/verify-feeds.mjs` after deploying.

8. DESIGN.md redesign (Binance-style trading platform): a presentation layer at the end of src/app/globals.css
   ("DESIGN.md THEME"). Near-black #0b0e11 canvas, #1e2329 cards with #2b3139 hairlines, flat surfaces (no glass,
   glow or aurora), one accent (yellow #fcd535) on primary actions and the logo tile only, #0ecb81/#f6465d for
   price direction, IBM Plex Sans/Mono (open stand-ins for BinanceNova/BinancePlex), quick entrance animations,
   and a floating bottom dock on phones. No component, state or behaviour was changed.
   Fonts changed in src/app/layout.tsx (next/font IBM_Plex_Sans + IBM_Plex_Mono; CSS variable names unchanged).
   Delete the DESIGN.md THEME block to restore the previous look.

9. Immersive 3D redesign + landing page. Fonts: Geist (UI), Geist Mono (figures), Instrument Serif (headlines) via
   next/font in src/app/layout.tsx. New src/components/Landing.tsx: a dependency-free canvas 3D lattice that follows
   the pointer and dives toward the camera on entry, scroll-revealed sections, 3D tilt cards; shown once per browser
   session (press Enter or Skip). App screens arrive in perspective; noise reduced (quieter ticker, hidden "HUD v2"
   badge, softer edges, tabular figures). Styles: final "IMMERSIVE 3D" block in src/app/globals.css.
   Landing is mounted by one line in src/app/page.tsx (<Landing />); remove it to disable the landing page.

10. Desk polish (final "DESK POLISH" block in src/app/globals.css): readable type scale (labels were 8.5-10.5px),
    quiet sans labels instead of mono caps, editorial page titles, nested boxes flattened into one surface level,
    explainer paragraph and duplicate ticker removed on the Desk, consistent radius/spacing, and chart overlays
    that stack instead of colliding on phones and mid-width screens.

11. Desk liquid-glass hierarchy (final "DESK · LIQUID GLASS HIERARCHY" block in src/app/globals.css, plus
    src/components/GlassLight.tsx mounted by one line in page.tsx). The chart and the verdict card are liquid glass
    over the 3D engine backdrop with a pointer-following highlight; the price is the largest element; all other
    panels stay visible but recede into quiet hairline sections. Nothing is hidden. Remove the block to revert.

12. Smart Money Concepts chart overlay (SMC chip in the chart toolbar; off by default). src/lib/smc.ts computes market
    structure breaks (BOS / CHoCH), order blocks and fair value gaps from confirmed pivots only (no look-ahead);
    src/components/Chart.tsx draws zones behind the candles and labels on top. This is an in-house implementation of
    the standard SMC ideas. It is NOT the LuxAlgo indicator, which is proprietary TradingView code.
