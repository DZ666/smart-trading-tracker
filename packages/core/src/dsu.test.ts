import { test } from "node:test";
import assert from "node:assert/strict";
import { buildClusters, DisjointSet } from "./dsu.ts";
import { solToLamports, lamportsToSol, priceScaled, multipleBps } from "./money.ts";

test("dsu unions and sizes", () => {
  const d = new DisjointSet<string>();
  d.union("a", "b");
  d.union("b", "c");
  assert.equal(d.connected("a", "c"), true);
  assert.equal(d.sizeOf("a"), 3);
  assert.equal(d.connected("a", "z"), false);
});

test("co_entry не склеивает компоненты без сильных рёбер", () => {
  const r = buildClusters([
    { src: "x", dst: "y", type: "co_entry", weight: 1 },
  ]);
  assert.equal(r.clusters.size, 0);
  assert.equal(r.rejectedCoEntry, 1);
});

test("co_entry склеивает только подтверждённые компоненты", () => {
  const r = buildClusters([
    { src: "a", dst: "b", type: "funding", weight: 1 },
    { src: "c", dst: "d", type: "cex_deposit", weight: 1 },
    { src: "b", dst: "c", type: "co_entry", weight: 1 },
  ]);
  assert.equal(r.clusters.size, 1);
  assert.deepEqual([...r.clusters.values()][0], ["a", "b", "c", "d"]);
});

test("исключённые адреса не участвуют", () => {
  const r = buildClusters(
    [
      { src: "a", dst: "cex", type: "funding", weight: 1 },
      { src: "b", dst: "cex", type: "funding", weight: 1 },
    ],
    { excluded: new Set(["cex"]) },
  );
  assert.equal(r.clusters.size, 0);
});

test("гигантские кластеры отбрасываются", () => {
  const edges = Array.from({ length: 30 }, (_, i) => ({
    src: "hub",
    dst: `w${i}`,
    type: "funding" as const,
    weight: 1,
  }));
  const r = buildClusters(edges, { maxClusterSize: 10 });
  assert.equal(r.clusters.size, 0);
  assert.equal(r.oversized.length, 1);
});

test("money: без двоичной погрешности", () => {
  assert.equal(solToLamports(0.1) + solToLamports(0.2), solToLamports(0.3));
  assert.equal(lamportsToSol(1_500_000_000n), 1.5);
  assert.equal(multipleBps(priceScaled(100n, 10n), priceScaled(300n, 10n)), 30_000);
});
