import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "./index.ts";

test("по умолчанию самый безопасный режим и бесплатные провайдеры", () => {
  const c = loadConfig({});
  assert.equal(c.mode, "dry-run");
  assert.equal(c.rpc.provider, "free");
  assert.equal(c.stream.provider, "polling");
});

test("платный провайдер без ключа падает на free", () => {
  const c = loadConfig({ RPC_PROVIDER: "helius", STREAM_PROVIDER: "yellowstone" });
  assert.equal(c.rpc.provider, "free");
  assert.equal(c.stream.provider, "polling");
});

test("live без ключа кошелька не стартует", () => {
  assert.throws(() => loadConfig({ TRADING_MODE: "live" }), /TRADING_KEYPAIR_PATH/);
});
