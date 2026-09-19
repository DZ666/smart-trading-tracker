import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCsv, toCsv } from "./csv.ts";
import { median, maxDrawdown } from "./stats.ts";
import { clusterWallets } from "./cluster.ts";
import { scoreClusters } from "./score.ts";
import type { Dataset } from "./load.ts";

test("csv: кавычки и запятые в поле", () => {
  const rows = parseCsv('mint,name\nabc,"Doge, the ""real"" one"\n');
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!["name"], 'Doge, the "real" one');
  assert.match(toCsv(rows), /"Doge, the ""real"" one"/);
});

test("stats", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.equal(maxDrawdown([1, 2, 1, 3]), -0.5);
});

function dataset(): Dataset {
  const now = (m: number) => new Date(Date.UTC(2026, m, 15));
  return {
    launches: [0, 1, 2, 3, 4].map((i) => ({
      mint: `mint${i}`, creator: "devA", createdSlot: 1000 + i, createdAt: now(i % 3),
      symbol: `S${i}`, migratedAt: i < 3 ? now(i % 3) : null,
    })),
    roles: [0, 1, 2, 3, 4].map((i) => ({
      mint: `mint${i}`, wallet: "bundlerB", role: "bundler", slotDelta: 1, supplyPct: 0.1, spentSol: 1,
    })),
    fates: new Map([0, 1, 2, 3, 4].map((i) => [`mint${i}`, {
      mint: `mint${i}`, peakMultiple: 5, timeToPeakSec: 600, lifetimeSec: 7200, isRug: false, volumeSol: 100,
    }])),
    edges: [{ src: "devA", dst: "bundlerB", type: "funding", weight: 1, evidenceCount: 1 }],
    trades: [0, 1, 2, 3, 4].flatMap((i) => [
      { wallet: "devA", mint: `mint${i}`, side: "buy" as const, solAmount: 1, tokenAmount: 100, blockTime: now(i % 3) },
      { wallet: "devA", mint: `mint${i}`, side: "sell" as const, solAmount: 3, tokenAmount: 100, blockTime: now(i % 3) },
    ]),
    exclusions: new Set<string>(),
  };
}

test("кластер собирается и получает положительный PnL по трём месяцам", () => {
  const ds = dataset();
  const cs = clusterWallets(ds);
  assert.equal(cs.clusters.size, 1);

  const reports = scoreClusters(ds, cs);
  const r = reports[0]!;
  assert.equal(r.rejectReason, null);
  assert.equal(r.launchCount, 5);
  assert.equal(r.migrationRate, 0.6);
  assert.equal(r.realizedPnlSol, 10);
  assert.equal(r.winRate, 1);
  assert.equal(r.profitableMonths, 3);
});

test("кластер с мгновенным пиком отсекается: выйти не успеем", () => {
  const ds = dataset();
  for (const f of ds.fates.values()) f.timeToPeakSec = 20;
  const reports = scoreClusters(ds, clusterWallets(ds));
  assert.match(reports[0]!.rejectReason ?? "", /выйти не успеем/);
});

test("кластер с высокой долей supply отсекается", () => {
  const ds = dataset();
  for (const r of ds.roles) r.supplyPct = 0.6;
  const reports = scoreClusters(ds, clusterWallets(ds));
  assert.match(reports[0]!.rejectReason ?? "", /bundle_supply/);
});
