import { test } from "node:test";
import assert from "node:assert/strict";
import { dedupeEdges } from "./repo/graph.ts";

test("повторы по (src, dst, type) схлопываются", () => {
  const out = dedupeEdges([
    { src: "a", dst: "b", type: "cex_deposit", weight: 0.9, evidenceCount: 1 },
    { src: "a", dst: "b", type: "cex_deposit", weight: 0.9, evidenceCount: 2 },
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0]?.evidenceCount, 3, "доказательства складываются");
});

test("берётся максимальный вес", () => {
  const out = dedupeEdges([
    { src: "a", dst: "b", type: "co_entry", weight: 0.3, evidenceCount: 1 },
    { src: "a", dst: "b", type: "co_entry", weight: 0.8, evidenceCount: 1 },
  ]);
  assert.equal(out[0]?.weight, 0.8);
});

test("разные типы рёбер между теми же кошельками не смешиваются", () => {
  const out = dedupeEdges([
    { src: "a", dst: "b", type: "funding", weight: 1, evidenceCount: 1 },
    { src: "a", dst: "b", type: "co_entry", weight: 0.5, evidenceCount: 1 },
  ]);
  assert.equal(out.length, 2);
});

test("направление ребра учитывается", () => {
  const out = dedupeEdges([
    { src: "a", dst: "b", type: "funding", weight: 1, evidenceCount: 1 },
    { src: "b", dst: "a", type: "funding", weight: 1, evidenceCount: 1 },
  ]);
  assert.equal(out.length, 2);
});

test("исходный массив не мутируется", () => {
  const input = [
    { src: "a", dst: "b", type: "funding" as const, weight: 1, evidenceCount: 1 },
    { src: "a", dst: "b", type: "funding" as const, weight: 1, evidenceCount: 5 },
  ];
  dedupeEdges(input);
  assert.equal(input[0]?.evidenceCount, 1);
});
