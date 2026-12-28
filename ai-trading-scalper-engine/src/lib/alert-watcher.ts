import { pool } from "@/db";
import { getCandles } from "@/lib/market";
import { fmtPrice, instrument, type Candle } from "@/lib/engine";
import { sendTelegram } from "@/lib/notify";

export type AlertRow = { id: number; symbol: string; condition: string; price: number; note: string };

/** True if price traded through the level in the supplied (recent) candles. */
export function alertHit(a: Pick<AlertRow, "condition" | "price">, recent: Candle[]): boolean {
  if (!recent.length) return false;
  return a.condition === "BELOW" ? Math.min(...recent.map((c) => c.l)) <= a.price : Math.max(...recent.map((c) => c.h)) >= a.price;
}

/**
 * Fire an alert exactly once. The conditional UPDATE is the lock: whichever caller (browser tab
 * or server watcher) flips active→false first is the only one that sends the phone message.
 */
export async function fireAlert(id: number): Promise<boolean> {
  const r = await pool.query<AlertRow>(
    `UPDATE alerts SET active = false WHERE id = $1 AND active = true RETURNING id, symbol, condition, price, note`,
    [id],
  );
  const a = r.rows[0];
  if (!a) return false;
  const label = (() => { try { return instrument(a.symbol).label; } catch { return a.symbol; } })();
  const level = (() => { try { return fmtPrice(a.price, a.symbol); } catch { return String(a.price); } })();
  const res = await sendTelegram(
    `TALON alert: ${label} ${a.condition === "ABOVE" ? "traded through" : "dropped to"} ${level}.${a.note ? ` ${a.note}.` : ""} Wait for a confirming close before entering.`,
  );
  if (!res.ok && !/not configured/i.test(res.error ?? "")) console.warn("[alerts] telegram failed:", res.error);
  return true;
}

export async function checkAlertsOnce(): Promise<number> {
  const { rows } = await pool.query<AlertRow>(`SELECT id, symbol, condition, price, note FROM alerts WHERE active = true`);
  if (!rows.length) return 0;
  let fired = 0;
  for (const symbol of new Set(rows.map((r) => r.symbol))) {
    let recent: Candle[];
    try {
      recent = (await getCandles(symbol, "1m", 5)).candles.slice(-3);
    } catch {
      continue; // feed down for this market — try again next pass, never guess
    }
    for (const a of rows.filter((r) => r.symbol === symbol)) {
      if (alertHit(a, recent) && (await fireAlert(a.id))) fired++;
    }
  }
  return fired;
}

const g = globalThis as typeof globalThis & { __talonAlertWatcher?: NodeJS.Timeout };
export function startAlertWatcher(): void {
  if (typeof window !== "undefined" || g.__talonAlertWatcher) return;
  const run = () => { checkAlertsOnce().catch((e) => console.warn("[alerts] watcher pass failed:", e instanceof Error ? e.message : e)); };
  g.__talonAlertWatcher = setInterval(run, 20_000);
  g.__talonAlertWatcher.unref?.();
  setTimeout(run, 4000).unref?.();
}
