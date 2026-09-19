import { test } from "node:test";
import assert from "node:assert/strict";
import { solToLamports } from "@stt/core";
import { RiskGuard, type AccountState } from "./guard.ts";

const limits = {
  maxPosition: solToLamports(0.5),
  maxPositionPctOfBank: 2,
  maxOpenPositions: 3,
  maxTradesPerHour: 20,
  maxTradesPerDay: 100,
  dailyLossLimit: solToLamports(1),
  maxTotalExposure: solToLamports(1),
  minSolReserve: solToLamports(0.05),
};

const state = (over: Partial<AccountState> = {}): AccountState => ({
  balance: solToLamports(10),
  bank: solToLamports(10),
  exposure: 0n,
  openPositions: 0,
  tradesLastHour: 0,
  tradesToday: 0,
  pnlToday: 0n,
  ...over,
});

test("размер режется долей банка", () => {
  const d = new RiskGuard(limits).check(solToLamports(0.5), state());
  assert.equal(d.allowed, true);
  assert.equal(d.size, solToLamports(0.2)); // 2% от 10 SOL
});

test("дневной лимит убытка блокирует покупки", () => {
  const d = new RiskGuard(limits).check(solToLamports(0.1), state({ pnlToday: solToLamports(-1) }));
  assert.equal(d.allowed, false);
  assert.match(d.reason ?? "", /дневной лимит убытка/);
});

test("экспозиция не превышается", () => {
  const d = new RiskGuard(limits).check(solToLamports(0.5), state({ exposure: solToLamports(0.95) }));
  assert.equal(d.allowed, false);
  assert.match(d.reason ?? "", /экспозиция/);
});

test("резерв на комиссии сохраняется", () => {
  const d = new RiskGuard(limits).check(
    solToLamports(0.5),
    state({ balance: solToLamports(0.06), bank: solToLamports(100) }),
  );
  assert.equal(d.allowed, false);
  assert.match(d.reason ?? "", /резерва/);
});

test("лимит открытых позиций", () => {
  const d = new RiskGuard(limits).check(solToLamports(0.1), state({ openPositions: 3 }));
  assert.equal(d.allowed, false);
  assert.match(d.reason ?? "", /открыто позиций/);
});
