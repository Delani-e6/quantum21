import { pool } from "@/db";
import type { JTrade } from "./behavior";

export async function loadJournal(limit = 300): Promise<JTrade[]> {
  const { rows } = await pool.query(
    `SELECT id, symbol, side, entry, stop, target, risk_amount, exit_price, pnl, r_multiple, grade, created_at, closed_at
       FROM trades WHERE status = 'CLOSED' AND closed_at IS NOT NULL ORDER BY closed_at DESC LIMIT $1`,
    [limit],
  );
  return rows.map((r) => ({
    id: r.id, symbol: r.symbol, side: r.side, entry: r.entry, stop: r.stop, target: r.target,
    riskAmount: Number(r.risk_amount) || 0, exitPrice: r.exit_price, pnl: r.pnl, rMultiple: r.r_multiple,
    grade: r.grade ?? "—", createdAt: r.created_at, closedAt: r.closed_at,
  }));
}
