import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_FILTERS, filterSignal, jobPriority, type EntryContext, type LaunchContext } from "./filters.ts";

const launch = (over: Partial<LaunchContext> = {}): LaunchContext => ({
  kind: "launch",
  bundleSupplyPct: 0.1,
  tickerReplayed: false,
  mintAuthorityRevoked: null,
  freezeAuthorityRevoked: null,
  hasRecentPosition: false,
  ...over,
});

const entry = (over: Partial<EntryContext> = {}): EntryContext => ({
  kind: "entry",
  tokenAgeSec: 120,
  poolLiquiditySol: 20,
  mintAuthorityRevoked: true,
  freezeAuthorityRevoked: true,
  hasRecentPosition: false,
  tickerReplayed: false,
  ...over,
});

test("нормальный launch проходит", () => {
  assert.equal(filterSignal(launch()), null);
});

test("кластер забрал слишком много supply — не входим", () => {
  assert.match(filterSignal(launch({ bundleSupplyPct: 0.6 })) ?? "", /supply/);
});

test("повторный тикер того же кластера — приманка", () => {
  assert.match(filterSignal(launch({ tickerReplayed: true })) ?? "", /тикера/);
});

test("не отозванный mint authority блокирует entry", () => {
  assert.match(filterSignal(entry({ mintAuthorityRevoked: false })) ?? "", /mint authority/);
});

test("старый токен и пустой пул отсекаются", () => {
  assert.match(filterSignal(entry({ tokenAgeSec: 10_000 })) ?? "", /старше/);
  assert.match(filterSignal(entry({ poolLiquiditySol: 0.5 })) ?? "", /ликвидность/);
});

test("повторная позиция по минту блокируется", () => {
  assert.match(filterSignal(entry({ hasRecentPosition: true })) ?? "", /уже была позиция/);
});

test("launch приоритетнее entry, ранг решает внутри типа", () => {
  assert.ok(jobPriority("launch", 50) < jobPriority("entry", 1));
  assert.ok(jobPriority("launch", 1) < jobPriority("launch", 2));
  void DEFAULT_FILTERS;
});
