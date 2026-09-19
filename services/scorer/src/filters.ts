import { DEFAULT_SCORING_THRESHOLDS, type ScoringThresholds } from "@stt/core";

export interface Dossier {
  clusterId: string;
  memberCount: number;
  launchCount: number;
  launches60d: number;
  earlyEntryCount: number;
  migrationRate: number | null;
  medianPeakMultiple: number | null;
  medianTimeToPeakSec: number | null;
  rugRate: number;
  lastLaunchAt: Date | null;
  bundleSupplyPct: number | null;
  realizedPnlSol: bigint;
  medianRoi: number;
  winRate: number;
  tradeCount: number;
  medianHoldSec: number;
  sizeWeightedRoi: number;
  medianDevExitMultiple: number | null;
  devHoldsAfterMigration: number;
}

/**
 * Раздел 6 ТЗ, фильтры-исключения.
 *
 * Отдельно про последний пункт: кластер без предсказуемого сценария выхода
 * в активный список не попадает, каким бы прибыльным он ни был. Прибыль
 * стратегии — не в том, что мы вошли, а в том, что вышли раньше кластера;
 * если мы не знаем, на каком множителе он выходит, выйти раньше нечем.
 */
export function rejectReason(d: Dossier, t: ScoringThresholds = DEFAULT_SCORING_THRESHOLDS): string | null {
  const total = d.launchCount + d.earlyEntryCount;

  if (total < t.minLaunchCount) return `мало запусков и входов: ${total} < ${t.minLaunchCount}`;
  if (d.launchCount > 0 && d.launches60d < t.minLaunchesLast60d) {
    return `активность: ${d.launches60d} запусков за 60 дней < ${t.minLaunchesLast60d}`;
  }
  if (d.lastLaunchAt && Date.now() - d.lastLaunchAt.getTime() > 30 * 86_400_000 && d.earlyEntryCount === 0) {
    return "без запусков больше 30 дней — в архив";
  }
  if (d.rugRate > t.maxRugRate) {
    return `rug_rate ${(d.rugRate * 100).toFixed(0)}% — сливают без роста, бесполезны`;
  }
  if (d.medianTimeToPeakSec !== null && d.medianTimeToPeakSec < t.minMedianTimeToPeakSec) {
    return `median_time_to_peak ${Math.round(d.medianTimeToPeakSec)}с — физически не успеем выйти`;
  }
  if (d.bundleSupplyPct !== null && d.bundleSupplyPct > t.maxBundleSupplyPct) {
    return `bundle_supply ${(d.bundleSupplyPct * 100).toFixed(0)}% — любой их выход обвалит цену`;
  }
  if (d.launchCount > 0 && (d.migrationRate ?? 0) < t.minMigrationRate) {
    return `migration_rate ${((d.migrationRate ?? 0) * 100).toFixed(0)}% ниже порога`;
  }
  if (d.tradeCount === 0) return "нет закрытых позиций — PnL не посчитать";
  if (d.medianDevExitMultiple === null) {
    return "нет предсказуемого сценария выхода — правила выхода не на чем строить";
  }
  // Вход и выход в одной транзакции — техническая обвязка, не команда.
  if (d.medianHoldSec <= 0) return "вход и выход в одной транзакции — техническая обвязка";
  return null;
}

/**
 * Ранжирование. Абсолютный PnL сознательно не главный критерий: один
 * удачный запуск из ста — это не стратегия (раздел 10). Вес получают
 * повторяемость (migration_rate, win_rate) и размер окна на выход.
 */
export function rankScore(d: Dossier): number {
  const exitRoom = Math.min((d.medianTimeToPeakSec ?? 0) / 300, 3);
  return (
    (d.migrationRate ?? 0) * 40 +
    d.winRate * 25 +
    Math.tanh(d.sizeWeightedRoi) * 20 +
    exitRoom * 10 +
    Math.min(d.launchCount, 30) * 0.5 -
    d.rugRate * 30
  );
}
