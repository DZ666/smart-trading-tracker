import { test } from "node:test";
import assert from "node:assert/strict";
import { RateLimiter } from "./free/rate-limiter.ts";

test("rate limiter держит заданный rps", async () => {
  const rl = new RateLimiter(20, 1);
  const t0 = Date.now();
  for (let i = 0; i < 5; i++) await rl.take();
  const dt = Date.now() - t0;
  assert.ok(dt >= 150, `ожидали >=150мс на 5 запросов при 20rps, получили ${dt}`);
});
