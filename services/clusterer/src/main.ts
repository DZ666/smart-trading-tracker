import { buildClusters, type ClusterEdgeInput } from "@stt/core";
import {
  clusterSizeHistogram, excludedAddresses, listEdges, refreshClusterFlows, writeClusterVersion,
} from "@stt/db";
import { clusterCountGauge } from "@stt/metrics";
import { createHash } from "node:crypto";
import { buildCexDepositEdges, buildCoEntryEdges, buildFingerprintEdges, buildFundingEdges } from "./edges.js";
import { applyExclusions } from "./exclusions.js";
import type { ClusterThresholds } from "./thresholds.js";

/**
 * Сервис 2 (раздел 5 ТЗ). Ежедневный джоб, не демон:
 * инкрементально добавляет рёбра за сутки и ПОЛНОСТЬЮ пересобирает DSU.
 * Полная пересборка дешевле инкрементальной поддержки компонентов —
 * миллионы рёбер союзятся за минуты.
 *
 *   pnpm --filter @stt/clusterer start -- --days=1
 */
export function clusterId(members: readonly string[]): string {
  return createHash("sha1").update([...members].sort().join(",")).digest("hex").slice(0, 16);
}

export async function runClustering(t: ClusterThresholds, sinceDays: number): Promise<void> {
  const since = new Date(Date.now() - sinceDays * 86_400_000);
  const t0 = Date.now();

  console.log(`исключения...`);
  const excl = await applyExclusions(t);
  console.log(`  ручных ${excl.manual}, по степени в графе ${excl.byDegree}`);

  console.log(`рёбра с ${since.toISOString().slice(0, 10)}...`);
  for (const build of [buildFundingEdges, buildCexDepositEdges, buildCoEntryEdges, buildFingerprintEdges]) {
    const res = await build(t, since);
    console.log(`  ${res.type.padEnd(12)} ${res.edges}`);
  }

  console.log("сборка компонентов...");
  const edges = await listEdges(t.minEdgeWeight);
  const excluded = await excludedAddresses();
  const input: ClusterEdgeInput<string>[] = edges.map((e) => ({
    src: e.src, dst: e.dst, type: e.type, weight: e.weight,
  }));
  const result = buildClusters(input, {
    minWeight: t.minEdgeWeight,
    maxClusterSize: t.maxClusterSize,
    excluded,
  });

  const named = new Map<string, string[]>();
  for (const members of result.clusters.values()) named.set(clusterId(members), [...members]);

  const version = await writeClusterVersion(named);
  // Сводка переводов по кластерам — производная от нового состава,
  // поэтому считается здесь же, а не в обработчике запроса дашборда.
  const flows = await refreshClusterFlows();
  const histogram = await clusterSizeHistogram();
  for (const [bucket, n] of Object.entries(histogram)) clusterCountGauge.set({ bucket }, n);

  console.log(
    `готово за ${((Date.now() - t0) / 1000).toFixed(1)}с: кластеров ${version.clusterCount}, ` +
      `кошельков ${version.walletCount}, отброшено co_entry ${result.rejectedCoEntry}, ` +
      `гигантов ${result.oversized.length}`,
  );
  console.log(`сводка переводов пересчитана: кластеров с переводами ${flows}`);
  console.log("распределение размеров:", JSON.stringify(histogram));

  // Раздел 5 ТЗ: автоконтроль качества. Здоровое распределение — много
  // кластеров по 2–15 кошельков. Гигант означает склейку через сервисный
  // адрес, и тогда все дальнейшие метрики бессмысленны.
  if (result.oversized.length > 0) {
    console.warn(
      `ВНИМАНИЕ: ${result.oversized.length} компонентов больше ${t.maxClusterSize} кошельков отброшено. ` +
        `Почти наверняка в графе остался незаблокированный сервисный адрес — ` +
        `пополните KNOWN_SERVICE_ADDRESSES или снизьте excludeDegreeThreshold.`,
    );
  }
}

