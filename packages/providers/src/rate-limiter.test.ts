import { test } from "node:test";
import assert from "node:assert/strict";
import { RateLimiter } from "./free/rate-limiter.ts";

test("держит заданный rps", async () => {
  const rl = new RateLimiter(20, 1);
  const t0 = Date.now();
  for (let i = 0; i < 5; i++) await rl.take();
  const dt = Date.now() - t0;
  assert.ok(dt >= 150, `ожидали >=150мс на 5 запросов при 20rps, получили ${dt}`);
});

test("429 режет скорость вдвое и не опускается ниже минимума", () => {
  const rl = new RateLimiter(8, 1, 0.5);
  assert.equal(rl.rps, 8);
  rl.penalize();
  assert.equal(rl.rps, 4);
  for (let i = 0; i < 20; i++) rl.penalize();
  assert.equal(rl.rps, 0.5);
});

test("скорость возвращается только после долгой серии успехов", () => {
  const rl = new RateLimiter(8, 1);
  rl.penalize();
  const reduced = rl.rps;
  for (let i = 0; i < 49; i++) rl.reward();
  assert.equal(rl.rps, reduced, "сорок девять успехов — ещё рано");
  rl.reward();
  assert.ok(rl.rps > reduced, "после пятидесяти скорость растёт");
});

test("после 429 выдерживается пауза", async () => {
  const rl = new RateLimiter(100, 10);
  rl.penalize(300);
  const t0 = Date.now();
  await rl.take();
  assert.ok(Date.now() - t0 >= 280, "запрос не должен уйти раньше конца паузы");
});
