import { getPool, type Pool } from "../index.js";
import { insertBatch } from "./batch.js";

export interface ScoreRow {
  clusterId: string;
  realizedPnlSol: bigint;
  medianRoi: number;
  winRate: number;
  tradeCount: number;
  medianHoldSec: number;
  sizeWeightedRoi: number;
  launchCount: number;
  earlyEntryCount: number;
  migrationRate: number;
  medianPeakMultiple: number;
  medianTimeToPeakSec: number;
  medianDevExitMultiple: number;
  devHoldsAfterMigration: number;
  bundleSupplyPct: number;
  rugRate: number;
  lastLaunchAt: Date | null;
  rank: number | null;
  isActive: boolean;
  rejectReason: string | null;
}

const COLUMNS = [
  "cluster_id", "computed_at", "realized_pnl_sol", "median_roi", "win_rate", "trade_count",
  "median_hold_sec", "size_weighted_roi", "launch_count", "early_entry_count", "migration_rate",
  "median_peak_multiple", "median_time_to_peak_sec", "median_dev_exit_multiple",
  "dev_holds_after_migration", "bundle_supply_pct", "rug_rate", "last_launch_at",
  "rank", "is_active", "reject_reason",
];

export async function writeScores(
  rows: readonly ScoreRow[],
  computedAt = new Date(),
  db: Pool = getPool(),
): Promise<number> {
  return insertBatch(
    db, "cluster_score", COLUMNS,
    rows.map((r) => [
      r.clusterId, computedAt, r.realizedPnlSol.toString(), r.medianRoi, r.winRate, r.tradeCount,
      Math.round(r.medianHoldSec), r.sizeWeightedRoi, r.launchCount, r.earlyEntryCount, r.migrationRate,
      r.medianPeakMultiple, Math.round(r.medianTimeToPeakSec), r.medianDevExitMultiple,
      r.devHoldsAfterMigration, r.bundleSupplyPct, r.rugRate, r.lastLaunchAt,
      r.rank, r.isActive, r.rejectReason,
    ]),
    "(cluster_id, computed_at) DO NOTHING",
  );
}

export interface ActiveCluster {
  clusterId: string;
  rank: number;
  medianDevExitMultiple: number;
  medianTimeToPeakSec: number;
  bundleSupplyPct: number;
  wallets: string[];
}

/**
 * Активный список для трекера (раздел 7) и правил выхода (раздел 8).
 * Берём последнюю версию скоров; кошельки — из текущего состава кластеров.
 */
export async function activeClusters(db: Pool = getPool()): Promise<ActiveCluster[]> {
  const { rows } = await db.query<{
    cluster_id: string; rank: number; median_dev_exit_multiple: number;
    median_time_to_peak_sec: number; bundle_supply_pct: number; wallets: string[];
  }>(
    `WITH latest AS (SELECT MAX(computed_at) AS at FROM cluster_score)
     SELECT s.cluster_id, s.rank, s.median_dev_exit_multiple, s.median_time_to_peak_sec,
            s.bundle_supply_pct,
            COALESCE(ARRAY_AGG(m.wallet) FILTER (WHERE m.wallet IS NOT NULL), '{}') AS wallets
       FROM cluster_score s
       CROSS JOIN latest
       LEFT JOIN cluster_member m ON m.cluster_id = s.cluster_id
      WHERE s.computed_at = latest.at AND s.is_active
      GROUP BY s.cluster_id, s.rank, s.median_dev_exit_multiple, s.median_time_to_peak_sec, s.bundle_supply_pct
      ORDER BY s.rank`,
  );
  return rows.map((r) => ({
    clusterId: r.cluster_id,
    rank: r.rank,
    medianDevExitMultiple: r.median_dev_exit_multiple,
    medianTimeToPeakSec: r.median_time_to_peak_sec,
    bundleSupplyPct: r.bundle_supply_pct,
    wallets: r.wallets,
  }));
}

/**
 * Раздел 10 ТЗ: для бэктеста берём список, который был бы известен
 * НА МОМЕНТ сделки. Никакого заглядывания вперёд:
 * cluster_score.computed_at строго раньше момента сделки.
 */
export async function activeClustersAsOf(at: Date, db: Pool = getPool()): Promise<ActiveCluster[]> {
  const { rows } = await db.query<{
    cluster_id: string; rank: number; median_dev_exit_multiple: number;
    median_time_to_peak_sec: number; bundle_supply_pct: number; wallets: string[];
  }>(
    `WITH latest AS (SELECT MAX(computed_at) AS at FROM cluster_score WHERE computed_at < $1)
     SELECT s.cluster_id, s.rank, s.median_dev_exit_multiple, s.median_time_to_peak_sec,
            s.bundle_supply_pct,
            COALESCE(ARRAY_AGG(m.wallet) FILTER (WHERE m.wallet IS NOT NULL), '{}') AS wallets
       FROM cluster_score s
       CROSS JOIN latest
       LEFT JOIN cluster_member m ON m.cluster_id = s.cluster_id AND m.joined_at < $1
      WHERE s.computed_at = latest.at AND s.is_active
      GROUP BY s.cluster_id, s.rank, s.median_dev_exit_multiple, s.median_time_to_peak_sec, s.bundle_supply_pct
      ORDER BY s.rank`,
    [at],
  );
  return rows.map((r) => ({
    clusterId: r.cluster_id, rank: r.rank,
    medianDevExitMultiple: r.median_dev_exit_multiple,
    medianTimeToPeakSec: r.median_time_to_peak_sec,
    bundleSupplyPct: r.bundle_supply_pct,
    wallets: r.wallets,
  }));
}
