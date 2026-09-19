import { createHash } from "node:crypto";
import { buildClusters, EXCLUDED_SET, type ClusterEdgeInput } from "@stt/core";
import type { Dataset } from "./load.js";

export interface ClusterSet {
  /** clusterId -> кошельки */
  clusters: Map<string, string[]>;
  walletToCluster: Map<string, string>;
  rejectedCoEntry: number;
  oversized: number;
  sizeHistogram: Map<string, number>;
}

/** Стабильный id кластера: хеш отсортированного состава. Переживает пересборку. */
export function clusterId(members: readonly string[]): string {
  return createHash("sha1").update([...members].sort().join(",")).digest("hex").slice(0, 16);
}

export function clusterWallets(ds: Dataset, opts: { minWeight?: number; maxClusterSize?: number } = {}): ClusterSet {
  const excluded = new Set<string>([...EXCLUDED_SET, ...ds.exclusions]);
  const edges: ClusterEdgeInput<string>[] = ds.edges.map((e) => ({
    src: e.src, dst: e.dst, type: e.type, weight: e.weight,
  }));

  const res = buildClusters(edges, {
    minWeight: opts.minWeight ?? 0.3,
    maxClusterSize: opts.maxClusterSize ?? 500,
    excluded,
  });

  const clusters = new Map<string, string[]>();
  const walletToCluster = new Map<string, string>();
  for (const members of res.clusters.values()) {
    const id = clusterId(members);
    clusters.set(id, members);
    for (const w of members) walletToCluster.set(w, id);
  }

  // Раздел 5 ТЗ: здоровое распределение — много кластеров по 2–15 кошельков.
  const sizeHistogram = new Map<string, number>();
  const bucket = (n: number): string =>
    n <= 5 ? "2-5" : n <= 15 ? "6-15" : n <= 50 ? "16-50" : n <= 200 ? "51-200" : "200+";
  for (const m of clusters.values()) {
    const b = bucket(m.length);
    sizeHistogram.set(b, (sizeHistogram.get(b) ?? 0) + 1);
  }

  return {
    clusters,
    walletToCluster,
    rejectedCoEntry: res.rejectedCoEntry,
    oversized: res.oversized.length,
    sizeHistogram,
  };
}
