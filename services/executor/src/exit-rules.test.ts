import { test } from "node:test";
import assert from "node:assert/strict";
import { planExit, type ClusterExitParams, type ExitConfig, type PositionView } from "./exit-rules.ts";

const cfg: ExitConfig = {
  levels: [
    { atFraction: 0.35, sellFraction: 0.5 },
    { atFraction: 0.6, sellFraction: 0.3 },
    { atFraction: 0.85, sellFraction: 0.2 },
  ],
  trailingStopPct: 35,
  stopLossPct: 50,
  liquidityDropPct: 60,
  minHoldSec: 3,
};

const cluster: ClusterExitParams = { medianDevExitMultiple: 5, medianTimeToPeakSec: 600 };

const pos = (over: Partial<PositionView> = {}): PositionView => ({
  id: 1,
  entryPrice: 1_000n,
  peakPrice: 1_000n,
  tokenAmount: 1_000_000n,
  entrySol: 100_000_000n,
  realizedPnlSol: 0n,
  openedAtMs: 0,
  levelsDone: 0,
  ...over,
});

const market = (price: bigint, sec: number, liq = 1) => ({
  price, liquidityRatio: liq, nowMs: sec * 1000,
});

test("первый уровень возвращает вложенное", () => {
  // devExit 5 => первый уровень при ×(1 + 4*0.35) = ×2.4
  const a = planExit(pos(), market(2_500n, 60), cluster, cfg);
  assert.equal(a?.trigger, "return_principal");
  assert.ok(Math.abs((a?.fraction ?? 0) - 0.4) < 1e-9);
});

test("уровни всегда ниже множителя выхода кластера", () => {
  const last = cfg.levels.at(-1)!;
  const target = 1 + (cluster.medianDevExitMultiple - 1) * last.atFraction;
  assert.ok(target < cluster.medianDevExitMultiple);
});

test("второй уровень — частичный тейк", () => {
  const a = planExit(pos({ levelsDone: 1 }), market(3_500n, 60), cluster, cfg);
  assert.equal(a?.trigger, "target_multiple");
  assert.equal(a?.fraction, 0.3);
});

test("падение ликвидности обгоняет всё, даже защиту min hold", () => {
  const a = planExit(pos(), market(5_000n, 1, 0.2), cluster, cfg);
  assert.equal(a?.trigger, "liquidity_drop");
  assert.equal(a?.fraction, 1);
});

test("time stop закрывает позицию независимо от цены", () => {
  const a = planExit(pos(), market(1_100n, 700), cluster, cfg);
  assert.equal(a?.trigger, "time_stop");
});

test("trailing stop от пика", () => {
  // ×2.0 — ниже первой цели ×2.4, но от пика ×4 это -50%
  const a = planExit(pos({ peakPrice: 4_000n }), market(2_000n, 60), cluster, cfg);
  assert.equal(a?.trigger, "trailing_stop");
});

test("тейк приоритетнее трейлинга: сначала фиксируем, потом защищаемся", () => {
  const a = planExit(pos({ peakPrice: 4_000n }), market(2_500n, 60), cluster, cfg);
  assert.equal(a?.trigger, "return_principal");
});

test("жёсткий стоп-лосс", () => {
  const a = planExit(pos(), market(400n, 60), cluster, cfg);
  assert.equal(a?.trigger, "stop_loss");
});

test("в первые секунды не дёргаемся на шуме", () => {
  assert.equal(planExit(pos(), market(1_050n, 1), cluster, cfg), null);
});

test("ничего не делаем, когда цена в коридоре", () => {
  assert.equal(planExit(pos(), market(1_500n, 60), cluster, cfg), null);
});
