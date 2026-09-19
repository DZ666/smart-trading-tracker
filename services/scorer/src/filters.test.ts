import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORING_THRESHOLDS } from "@stt/core";
import { rankScore, rejectReason, type Dossier } from "./filters.ts";
import { buildScoreRows } from "./main.ts";

const good = (over: Partial<Dossier> = {}): Dossier => ({
  clusterId: "c1",
  memberCount: 6,
  launchCount: 12,
  launches60d: 7,
  earlyEntryCount: 3,
  migrationRate: 0.35,
  medianPeakMultiple: 6,
  medianTimeToPeakSec: 420,
  rugRate: 0.1,
  lastLaunchAt: new Date(),
  bundleSupplyPct: 0.12,
  realizedPnlSol: 5_000_000_000n,
  medianRoi: 0.8,
  winRate: 0.6,
  tradeCount: 30,
  medianHoldSec: 200,
  sizeWeightedRoi: 0.7,
  medianDevExitMultiple: 4.5,
  devHoldsAfterMigration: 0.2,
  ...over,
});

test("здоровый кластер проходит фильтры", () => {
  assert.equal(rejectReason(good()), null);
});

test("без сценария выхода не пускаем даже прибыльного", () => {
  const r = rejectReason(good({ medianDevExitMultiple: null, realizedPnlSol: 10_000_000_000n }));
  assert.match(r ?? "", /сценария выхода/);
});

test("мгновенный пик — не успеем выйти", () => {
  assert.match(rejectReason(good({ medianTimeToPeakSec: 30 })) ?? "", /не успеем/);
});

test("слишком много supply у кластера", () => {
  assert.match(rejectReason(good({ bundleSupplyPct: 0.8 })) ?? "", /обвалит цену/);
});

test("вход и выход в одной транзакции — техническая обвязка", () => {
  assert.match(rejectReason(good({ medianHoldSec: 0 })) ?? "", /обвязка/);
});

test("rug_rate выше порога", () => {
  assert.match(rejectReason(good({ rugRate: 0.9 })) ?? "", /сливают без роста/);
});

test("ранг: повторяемость важнее одного удачного запуска", () => {
  const repeatable = good({ migrationRate: 0.5, winRate: 0.7, sizeWeightedRoi: 0.5 });
  const lucky = good({ migrationRate: 0.02, winRate: 0.05, sizeWeightedRoi: 40 });
  assert.ok(rankScore(repeatable) > rankScore(lucky));
});

test("is_active только для top-N", () => {
  const dossiers = Array.from({ length: 5 }, (_, i) =>
    good({ clusterId: `c${i}`, migrationRate: 0.1 * (5 - i) }));
  const rows = buildScoreRows(dossiers, { ...DEFAULT_SCORING_THRESHOLDS, topN: 2 });
  assert.deepEqual(rows.filter((r) => r.isActive).map((r) => r.clusterId), ["c0", "c1"]);
  assert.equal(rows.find((r) => r.clusterId === "c4")?.rank, 5);
});
