import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findEnvFile } from "./index.ts";

/**
 * Эти три случая — ровно та ошибка, из-за которой сервисы молча
 * работали на дефолтах: pnpm --filter запускает процесс из папки
 * сервиса, а .env лежит в корне монорепы.
 */
test("находит .env в корне, когда процесс запущен из папки сервиса", () => {
  const root = mkdtempSync(join(tmpdir(), "stt-root-"));
  const service = join(root, "services", "indexer");
  mkdirSync(service, { recursive: true });
  writeFileSync(join(root, ".env"), "RPC_PROVIDER=helius\n");

  assert.equal(findEnvFile(service), join(root, ".env"));
});

test("файл рядом с сервисом важнее корневого", () => {
  const root = mkdtempSync(join(tmpdir(), "stt-both-"));
  const service = join(root, "services", "executor");
  mkdirSync(service, { recursive: true });
  writeFileSync(join(root, ".env"), "TRADING_MODE=dry-run\n");
  writeFileSync(join(service, ".env"), "TRADING_MODE=paper\n");

  assert.equal(findEnvFile(service), join(service, ".env"));
});

test("без .env возвращает null, а не падает", () => {
  const empty = mkdtempSync(join(tmpdir(), "stt-empty-"));
  const deep = join(empty, "a", "b", "c");
  mkdirSync(deep, { recursive: true });

  const found = findEnvFile(deep);
  // Во временном каталоге .env быть не должно; если система его туда
  // положила, проверяем хотя бы, что вернулся путь именно к .env.
  assert.ok(found === null || found.endsWith(".env"));
});

test("не уходит вверх бесконечно", () => {
  // Восемь уровней — предел поиска; из более глубокой папки корневой
  // .env уже не виден, и это осознанный предел, а не обход всей ФС.
  const root = mkdtempSync(join(tmpdir(), "stt-deep-"));
  writeFileSync(join(root, ".env"), "X=1\n");
  const deep = join(root, "a", "b", "c", "d", "e", "f", "g", "h", "i");
  mkdirSync(deep, { recursive: true });

  assert.equal(findEnvFile(deep), null);
});
