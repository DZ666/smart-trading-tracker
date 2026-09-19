import { DEFAULT_SCORING_THRESHOLDS, lamportsToSol, type ScoringThresholds } from "@stt/core";
import { closePool, getPool, writeScores, type ScoreRow } from "@stt/db";
import { DOSSIER_SQL } from "./dossier.sql.js";
import { rankScore, rejectReason, type Dossier } from "./filters.js";

/** Порог supply, при котором кластер бандлеров считается запускающим токен. */
const BUNDLE_LAUNCH_SUPPLY = 0.15;

export async function loadDossiers(): Promise<Dossier[]> {
  const { rows } = await getPool().query<Record<string, unknown>>(DOSSIER_SQL, [BUNDLE_LAUNCH_SUPPLY]);
  return rows.map((r) => ({
    clusterId: String(r["cluster_id"]),
    memberCount: Number(r["member_count"]),
    launchCount: Number(r["launch_count"]),
    launches60d: Number(r["launches_60d"]),
    earlyEntryCount: Number(r["early_entry_count"]),
    migrationRate: numOrNull(r["migration_rate"]),
    medianPeakMultiple: numOrNull(r["median_peak_multiple"]),
    medianTimeToPeakSec: numOrNull(r["median_time_to_peak_sec"]),
    rugRate: Number(r["rug_rate"] ?? 0),
    lastLaunchAt: (r["last_launch_at"] as Date | null) ?? null,
    bundleSupplyPct: numOrNull(r["bundle_supply_pct"]),
    realizedPnlSol: BigInt(String(r["realized_pnl_sol"] ?? "0").split(".")[0] ?? "0"),
    medianRoi: Number(r["median_roi"] ?? 0),
    winRate: Number(r["win_rate"] ?? 0),
    tradeCount: Number(r["trade_count"] ?? 0),
    medianHoldSec: Number(r["median_hold_sec"] ?? 0),
    sizeWeightedRoi: Number(r["size_weighted_roi"] ?? 0),
    medianDevExitMultiple: numOrNull(r["median_dev_exit_multiple"]),
    devHoldsAfterMigration: Number(r["dev_holds_after_migration"] ?? 0),
  }));
}

function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function buildScoreRows(dossiers: readonly Dossier[], t: ScoringThresholds): ScoreRow[] {
  const decided = dossiers.map((d) => ({ d, reason: rejectReason(d, t) }));
  const passing = decided
    .filter((x) => x.reason === null)
    .sort((a, b) => rankScore(b.d) - rankScore(a.d));

  const rankById = new Map<string, number>();
  passing.forEach((x, i) => rankById.set(x.d.clusterId, i + 1));

  return decided.map(({ d, reason }) => {
    const rank = rankById.get(d.clusterId) ?? null;
    return {
      clusterId: d.clusterId,
      realizedPnlSol: d.realizedPnlSol,
      medianRoi: d.medianRoi,
      winRate: d.winRate,
      tradeCount: d.tradeCount,
      medianHoldSec: d.medianHoldSec,
      sizeWeightedRoi: d.sizeWeightedRoi,
      launchCount: d.launchCount,
      earlyEntryCount: d.earlyEntryCount,
      migrationRate: d.migrationRate ?? 0,
      medianPeakMultiple: d.medianPeakMultiple ?? 0,
      medianTimeToPeakSec: d.medianTimeToPeakSec ?? 0,
      medianDevExitMultiple: d.medianDevExitMultiple ?? 0,
      devHoldsAfterMigration: d.devHoldsAfterMigration,
      bundleSupplyPct: d.bundleSupplyPct ?? 0,
      rugRate: d.rugRate,
      lastLaunchAt: d.lastLaunchAt,
      rank,
      // is_active только для top-N (раздел 6)
      isActive: rank !== null && rank <= t.topN,
      rejectReason: reason,
    };
  });
}

export async function runScoring(): Promise<void> {
  const topN = Number(process.argv.find((a) => a.startsWith("--top="))?.split("=")[1] ?? DEFAULT_SCORING_THRESHOLDS.topN);
  const thresholds: ScoringThresholds = { ...DEFAULT_SCORING_THRESHOLDS, topN };

  const dossiers = await loadDossiers();
  console.log(`кластеров с запусками или ранними входами: ${dossiers.length}`);

  const rows = buildScoreRows(dossiers, thresholds);
  const active = rows.filter((r) => r.isActive);
  await writeScores(rows);

  const reasons = new Map<string, number>();
  for (const r of rows) {
    if (!r.rejectReason) continue;
    const key = r.rejectReason.replace(/-?\d+[.,]?\d*/g, "N");
    reasons.set(key, (reasons.get(key) ?? 0) + 1);
  }
  console.log("отсеяно:");
  for (const [reason, n] of [...reasons].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${String(n).padStart(5)}  ${reason}`);
  }

  console.log(`\nактивный список: ${active.length}`);
  console.log(
    ["rank", "cluster", "lnch", "migr%", "peak×", "t2peak", "exit×", "PnL SOL", "win%"]
      .map((h, i) => h.padEnd([5, 18, 5, 6, 7, 8, 7, 10, 5][i] as number)).join(" "),
  );
  for (const r of active.slice(0, 20)) {
    console.log(
      [
        String(r.rank).padEnd(5),
        r.clusterId.padEnd(18),
        String(r.launchCount).padEnd(5),
        (r.migrationRate * 100).toFixed(0).padEnd(6),
        r.medianPeakMultiple.toFixed(1).padEnd(7),
        `${Math.round(r.medianTimeToPeakSec)}с`.padEnd(8),
        r.medianDevExitMultiple.toFixed(2).padEnd(7),
        lamportsToSol(r.realizedPnlSol).toFixed(2).padEnd(10),
        (r.winRate * 100).toFixed(0).padEnd(5),
      ].join(" "),
    );
  }
  await closePool();
}

