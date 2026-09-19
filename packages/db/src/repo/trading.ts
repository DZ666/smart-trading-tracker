import type { PositionState, SignalKind, TradingMode } from "@stt/core";
import { getPool, withTx, type Pool } from "../index.js";

export interface SignalInsert {
  clusterId: string;
  mint: string;
  kind: SignalKind;
  sourceSignature: string;
  sourceSlot: number;
  latencyMs: number;
  acted: boolean;
  rejectReason: string | null;
  walletsInWindow: number;
  clustersInMint: number;
  bundleSupplyPct: number | null;
}

/**
 * Раздел 7 ТЗ: отфильтрованные сигналы пишем тоже, с причиной.
 * Без них потом невозможно понять, фильтры спасают или режут прибыль.
 */
export async function insertSignal(s: SignalInsert, db: Pool = getPool()): Promise<number | null> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO signal (cluster_id, mint, kind, source_signature, source_slot, latency_ms,
                         acted, reject_reason, wallets_in_window, clusters_in_mint, bundle_supply_pct)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     ON CONFLICT (cluster_id, mint, kind, source_signature) DO NOTHING
     RETURNING id`,
    [s.clusterId, s.mint, s.kind, s.sourceSignature, s.sourceSlot, s.latencyMs,
     s.acted, s.rejectReason, s.walletsInWindow, s.clustersInMint, s.bundleSupplyPct],
  );
  return rows[0] ? Number(rows[0].id) : null;
}

export interface PositionRow {
  id: number;
  mint: string;
  clusterId: string | null;
  state: PositionState;
  entryPrice: bigint | null;
  entrySol: bigint;
  tokenAmount: bigint;
  peakPrice: bigint | null;
  realizedPnlSol: bigint;
  openedAt: Date | null;
}

/** Идемпотентность: открытая позиция по минту может быть только одна. */
export async function openPosition(
  p: { mint: string; signalId: number | null; clusterId: string | null; mode: TradingMode },
  db: Pool = getPool(),
): Promise<number | null> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO position (mint, signal_id, cluster_id, mode, state)
     VALUES ($1,$2,$3,$4,'pending')
     ON CONFLICT DO NOTHING
     RETURNING id`,
    [p.mint, p.signalId, p.clusterId, p.mode],
  );
  return rows[0] ? Number(rows[0].id) : null;
}

export async function markPositionOpen(
  id: number,
  fill: { entryPrice: bigint; entrySol: bigint; tokenAmount: bigint },
  db: Pool = getPool(),
): Promise<void> {
  await db.query(
    `UPDATE position SET state='open', entry_price=$2, entry_sol=$3, token_amount=$4,
            peak_price=$2, opened_at=COALESCE(opened_at, now())
       WHERE id=$1`,
    [id, fill.entryPrice.toString(), fill.entrySol.toString(), fill.tokenAmount.toString()],
  );
}

export async function updatePeak(id: number, price: bigint, db: Pool = getPool()): Promise<void> {
  await db.query(
    "UPDATE position SET peak_price = GREATEST(COALESCE(peak_price,0), $2) WHERE id = $1",
    [id, price.toString()],
  );
}

export async function reducePosition(
  id: number,
  sold: { tokenAmount: bigint; solReceived: bigint },
  db: Pool = getPool(),
): Promise<void> {
  await db.query(
    `UPDATE position
        SET token_amount = GREATEST(token_amount - $2, 0),
            realized_pnl_sol = realized_pnl_sol + $3
      WHERE id = $1`,
    [id, sold.tokenAmount.toString(), sold.solReceived.toString()],
  );
}

export async function closePosition(id: number, reason: string, db: Pool = getPool()): Promise<void> {
  await db.query(
    "UPDATE position SET state='closed', closed_at=now(), close_reason=$2 WHERE id=$1",
    [id, reason],
  );
}

export async function setPositionState(id: number, state: PositionState, db: Pool = getPool()): Promise<void> {
  await db.query("UPDATE position SET state=$2 WHERE id=$1", [id, state]);
}

export async function openPositions(db: Pool = getPool()): Promise<PositionRow[]> {
  const { rows } = await db.query<Record<string, unknown>>(
    `SELECT id, mint, cluster_id, state, entry_price, entry_sol, token_amount,
            peak_price, realized_pnl_sol, opened_at
       FROM position WHERE state IN ('open','closing') ORDER BY opened_at`,
  );
  return rows.map((r) => ({
    id: Number(r["id"]),
    mint: String(r["mint"]),
    clusterId: (r["cluster_id"] as string | null) ?? null,
    state: r["state"] as PositionState,
    entryPrice: r["entry_price"] === null ? null : BigInt(String(r["entry_price"])),
    entrySol: BigInt(String(r["entry_sol"] ?? 0)),
    tokenAmount: BigInt(String(r["token_amount"] ?? 0)),
    peakPrice: r["peak_price"] === null ? null : BigInt(String(r["peak_price"])),
    realizedPnlSol: BigInt(String(r["realized_pnl_sol"] ?? 0)),
    openedAt: (r["opened_at"] as Date | null) ?? null,
  }));
}

export interface ExecutionInsert {
  positionId: number;
  kind: "buy" | "sell";
  attempt: number;
  signature: string | null;
  requestedSol: bigint;
  filledSol: bigint;
  tokenAmount: bigint;
  slippageBps: number | null;
  feeSol: bigint;
  status: "pending" | "confirmed" | "failed" | "skipped";
  error: string | null;
}

/**
 * Идемпотентность по (position_id, kind, attempt) — раздел 8 ТЗ.
 * Повторная задача из очереди не должна купить дважды: вставка вернёт
 * null, и исполнитель поймёт, что эта попытка уже была.
 */
export async function recordExecution(e: ExecutionInsert, db: Pool = getPool()): Promise<number | null> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO execution (position_id, kind, attempt, signature, requested_sol, filled_sol,
                            token_amount, slippage_bps, fee_sol, status, error,
                            confirmed_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, CASE WHEN $10 = 'confirmed' THEN now() END)
     ON CONFLICT (position_id, kind, attempt) DO NOTHING
     RETURNING id`,
    [e.positionId, e.kind, e.attempt, e.signature, e.requestedSol.toString(), e.filledSol.toString(),
     e.tokenAmount.toString(), e.slippageBps, e.feeSol.toString(), e.status, e.error],
  );
  return rows[0] ? Number(rows[0].id) : null;
}

/** Раздел 9 ТЗ: дневной лимит убытка и счётчики сделок. */
export async function dailyStats(db: Pool = getPool()): Promise<{
  pnlToday: bigint; tradesToday: number; tradesLastHour: number; openCount: number; exposure: bigint;
}> {
  const { rows } = await db.query<Record<string, string>>(
    `SELECT
       COALESCE((SELECT SUM(realized_pnl_sol - entry_sol) FROM position
                  WHERE closed_at >= date_trunc('day', now())), 0)::text AS pnl_today,
       (SELECT COUNT(*) FROM execution WHERE kind='buy' AND status='confirmed'
          AND created_at >= date_trunc('day', now()))::text AS trades_today,
       (SELECT COUNT(*) FROM execution WHERE kind='buy' AND status='confirmed'
          AND created_at >= now() - interval '1 hour')::text AS trades_hour,
       (SELECT COUNT(*) FROM position WHERE state IN ('pending','open','closing'))::text AS open_count,
       COALESCE((SELECT SUM(entry_sol) FROM position WHERE state IN ('pending','open','closing')), 0)::text AS exposure`,
  );
  const r = rows[0] ?? {};
  return {
    pnlToday: BigInt(r["pnl_today"] ?? "0"),
    tradesToday: Number(r["trades_today"] ?? 0),
    tradesLastHour: Number(r["trades_hour"] ?? 0),
    openCount: Number(r["open_count"] ?? 0),
    exposure: BigInt(r["exposure"] ?? "0"),
  };
}

export async function recentlyTraded(mint: string, hours: number, db: Pool = getPool()): Promise<boolean> {
  const { rows } = await db.query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM position
      WHERE mint = $1 AND (state IN ('pending','open','closing')
         OR closed_at > now() - ($2 || ' hours')::interval)`,
    [mint, String(hours)],
  );
  return Number(rows[0]?.n ?? 0) > 0;
}

export { withTx };
