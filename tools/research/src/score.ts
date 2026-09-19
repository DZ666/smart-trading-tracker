import { DEFAULT_SCORING_THRESHOLDS, type ScoringThresholds } from "@stt/core";
import { median, monthKey } from "./stats.js";
import type { ClusterSet } from "./cluster.js";
import type { Dataset } from "./load.js";

export interface ClusterReport {
  clusterId: string;
  memberCount: number;
  launchCount: number;
  earlyEntryCount: number;
  migrationRate: number;
  medianPeakMultiple: number;
  medianTimeToPeakSec: number;
  bundleSupplyPct: number;
  rugRate: number;
  lastLaunchAt: Date | null;
  realizedPnlSol: number;
  medianRoi: number;
  winRate: number;
  tradeCount: number;
  /** PnL по месяцам — устойчивость, а не одна удачная сделка */
  monthlyPnl: Map<string, number>;
  profitableMonths: number;
  rejectReason: string | null;
  rank: number;
}

interface PositionAgg { boughtSol: number; soldSol: number; firstAt: Date | null; lastAt: Date | null }

/**
 * Раздел 6 ТЗ: досье строим на кластер, а не на кошелёк — кошельки ротируются,
 * команда остаётся. Реализованный PnL считаем по закрытым позициям:
 * непроданный остаток в прибыль не записываем, иначе любой холд выглядит
 * прибыльным по бумажной цене, которой на выходе не будет.
 */
export function scoreClusters(
  ds: Dataset,
  cs: ClusterSet,
  thresholds: ScoringThresholds = DEFAULT_SCORING_THRESHOLDS,
): ClusterReport[] {
  const launchByMint = new Map(ds.launches.map((l) => [l.mint, l]));

  // кластер -> запущенные им токены (участник — dev, либо держит supply как bundler)
  const clusterLaunches = new Map<string, Set<string>>();
  const clusterEarlyEntries = new Map<string, Set<string>>();
  const clusterBundleSupply = new Map<string, number[]>();

  for (const l of ds.launches) {
    const cid = cs.walletToCluster.get(l.creator);
    if (!cid) continue;
    (clusterLaunches.get(cid) ?? clusterLaunches.set(cid, new Set()).get(cid) as Set<string>).add(l.mint);
  }

  for (const r of ds.roles) {
    const cid = cs.walletToCluster.get(r.wallet);
    if (!cid) continue;
    if (r.role === "dev") {
      (clusterLaunches.get(cid) ?? clusterLaunches.set(cid, new Set()).get(cid) as Set<string>).add(r.mint);
    } else if (r.role === "bundler" || r.role === "sniper") {
      const launchedByThisCluster = clusterLaunches.get(cid)?.has(r.mint) ?? false;
      if (!launchedByThisCluster) {
        (clusterEarlyEntries.get(cid) ?? clusterEarlyEntries.set(cid, new Set()).get(cid) as Set<string>).add(r.mint);
      }
    }
    if (r.role === "bundler") {
      const arr = clusterBundleSupply.get(cid) ?? [];
      arr.push(r.supplyPct);
      clusterBundleSupply.set(cid, arr);
    }
  }

  // кластер -> mint -> агрегат позиции
  const positions = new Map<string, Map<string, PositionAgg>>();
  for (const t of ds.trades) {
    const cid = cs.walletToCluster.get(t.wallet);
    if (!cid) continue;
    const byMint = positions.get(cid) ?? positions.set(cid, new Map()).get(cid) as Map<string, PositionAgg>;
    const agg = byMint.get(t.mint) ?? { boughtSol: 0, soldSol: 0, firstAt: null, lastAt: null };
    if (t.side === "buy") agg.boughtSol += t.solAmount;
    else agg.soldSol += t.solAmount;
    if (t.blockTime) {
      if (!agg.firstAt || t.blockTime < agg.firstAt) agg.firstAt = t.blockTime;
      if (!agg.lastAt || t.blockTime > agg.lastAt) agg.lastAt = t.blockTime;
    }
    byMint.set(t.mint, agg);
  }

  const reports: ClusterReport[] = [];
  for (const [cid, members] of cs.clusters) {
    const launches = [...(clusterLaunches.get(cid) ?? [])];
    const earlyEntries = [...(clusterEarlyEntries.get(cid) ?? [])];
    const tokens = [...new Set([...launches, ...earlyEntries])];

    const fates = tokens.map((m) => ds.fates.get(m)).filter((f): f is NonNullable<typeof f> => Boolean(f));
    const migrated = launches.filter((m) => launchByMint.get(m)?.migratedAt).length;
    const lastLaunchAt = launches
      .map((m) => launchByMint.get(m)?.createdAt ?? null)
      .filter((d): d is Date => Boolean(d))
      .sort((a, b) => b.getTime() - a.getTime())[0] ?? null;

    const byMint = positions.get(cid) ?? new Map<string, PositionAgg>();
    const rois: number[] = [];
    const monthlyPnl = new Map<string, number>();
    let pnl = 0;
    let wins = 0;
    let closed = 0;
    for (const agg of byMint.values()) {
      if (agg.boughtSol <= 0 || agg.soldSol <= 0) continue; // незакрытые не считаем
      const p = agg.soldSol - agg.boughtSol;
      pnl += p;
      rois.push(p / agg.boughtSol);
      closed++;
      if (p > 0) wins++;
      const key = agg.lastAt ? monthKey(agg.lastAt) : "unknown";
      monthlyPnl.set(key, (monthlyPnl.get(key) ?? 0) + p);
    }

    const bundleSupply = clusterBundleSupply.get(cid) ?? [];
    const rep: ClusterReport = {
      clusterId: cid,
      memberCount: members.length,
      launchCount: launches.length,
      earlyEntryCount: earlyEntries.length,
      migrationRate: launches.length ? migrated / launches.length : 0,
      medianPeakMultiple: median(fates.map((f) => f.peakMultiple)),
      medianTimeToPeakSec: median(fates.map((f) => f.timeToPeakSec)),
      bundleSupplyPct: median(bundleSupply),
      rugRate: fates.length ? fates.filter((f) => f.isRug).length / fates.length : 0,
      lastLaunchAt,
      realizedPnlSol: pnl,
      medianRoi: median(rois),
      winRate: closed ? wins / closed : 0,
      tradeCount: closed,
      monthlyPnl,
      profitableMonths: [...monthlyPnl.values()].filter((v) => v > 0).length,
      rejectReason: null,
      rank: 0,
    };
    rep.rejectReason = rejectReason(rep, thresholds);
    reports.push(rep);
  }

  // Ранжируем по устойчивости, а не по абсолютному PnL: один удачный запуск
  // на сотню — это не стратегия (раздел 10).
  const active = reports.filter((r) => !r.rejectReason);
  active.sort((a, b) => score(b) - score(a));
  active.forEach((r, i) => (r.rank = i + 1));
  return reports.sort((a, b) => (a.rank || 1e9) - (b.rank || 1e9));
}

function score(r: ClusterReport): number {
  return r.profitableMonths * 10 + r.realizedPnlSol + r.migrationRate * 20 + r.medianRoi * 5;
}

/** Раздел 6 ТЗ: фильтры-исключения. Причину сохраняем — это данные для анализа. */
function rejectReason(r: ClusterReport, t: ScoringThresholds): string | null {
  const total = r.launchCount + r.earlyEntryCount;
  if (total < t.minLaunchCount) return `мало запусков/входов (${total} < ${t.minLaunchCount})`;
  if (r.rugRate > t.maxRugRate) return `rug_rate ${r.rugRate.toFixed(2)} выше порога ${t.maxRugRate}`;
  if (r.medianTimeToPeakSec > 0 && r.medianTimeToPeakSec < t.minMedianTimeToPeakSec)
    return `time_to_peak ${Math.round(r.medianTimeToPeakSec)}с — выйти не успеем`;
  if (r.bundleSupplyPct > t.maxBundleSupplyPct)
    return `bundle_supply ${(r.bundleSupplyPct * 100).toFixed(1)}% — любой их выход обвалит цену`;
  if (r.launchCount > 0 && r.migrationRate < t.minMigrationRate)
    return `migration_rate ${(r.migrationRate * 100).toFixed(1)}% ниже порога`;
  if (r.tradeCount === 0) return "нет закрытых позиций — PnL не посчитать";
  return null;
}
