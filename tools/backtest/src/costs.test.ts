import { test } from "node:test";
import assert from "node:assert/strict";
import { solToLamports } from "@stt/core";
import { applySlippage, slippageBps } from "./costs.ts";
import { computeMetrics, type SimTrade } from "./metrics.ts";

test("проскальзывание растёт с размером относительно глубины", () => {
  const depth = solToLamports(100);
  const small = slippageBps(solToLamports(1), depth);
  const large = slippageBps(solToLamports(50), depth);
  assert.ok(small < large);
  assert.ok(small > 0, "нулевого проскальзывания не бывает");
});

test("пустой пул означает полную потерю на проскальзывании", () => {
  assert.equal(slippageBps(solToLamports(1), 0n), 10_000);
});

test("applySlippage уменьшает сумму", () => {
  assert.equal(applySlippage(10_000n, 500), 9_500n);
});

const trade = (pnlSol: number, at: string, trigger = "time_stop"): SimTrade => ({
  mint: "m", clusterId: "c",
  openedAt: new Date(at), closedAt: new Date(at),
  entrySol: solToLamports(1), exitSol: solToLamports(1 + pnlSol),
  pnl: solToLamports(pnlSol), roi: pnlSol, holdSec: 100, trigger,
});

test("метрики ловят стратегию на одной удачной сделке", () => {
  const m = computeMetrics([
    trade(10, "2026-01-01"), trade(-0.3, "2026-01-02"), trade(-0.3, "2026-01-03"),
  ]);
  assert.ok(m.topTradeShare > 0.9, "одна сделка даёт почти весь PnL");
  assert.ok(Math.abs(m.winRate - 1 / 3) < 1e-9);
});

test("максимальная просадка считается по кривой капитала", () => {
  const m = computeMetrics([trade(1, "2026-01-01"), trade(-0.5, "2026-01-02")]);
  assert.ok(Math.abs(m.maxDrawdown - -0.5) < 1e-9);
});
