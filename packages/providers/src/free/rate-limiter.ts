/**
 * Token bucket, который умеет отступать под давлением.
 *
 * Публичные RPC не публикуют реальные лимиты и отвечают 429 по факту,
 * причём для тяжёлых методов вроде getBlock порог заметно ниже, чем для
 * getSlot. Статический rps тут не работает: угадать его нельзя, а
 * упереться в 429 значит потерять весь поток. Поэтому скорость
 * подбирается на ходу — вниз резко, вверх медленно.
 */
export class RateLimiter {
  private tokens: number;
  private last = Date.now();
  private currentRps: number;
  private backoffUntil = 0;
  private consecutiveOk = 0;

  constructor(
    private readonly maxRps: number,
    private readonly burst = Math.max(1, maxRps),
    private readonly minRps = 0.5,
  ) {
    this.tokens = this.burst;
    this.currentRps = maxRps;
  }

  get rps(): number {
    return this.currentRps;
  }

  async take(): Promise<void> {
    for (;;) {
      const now = Date.now();
      if (now < this.backoffUntil) {
        await sleep(this.backoffUntil - now);
        continue;
      }
      this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.currentRps);
      this.last = now;
      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }
      await sleep(Math.ceil(((1 - this.tokens) / this.currentRps) * 1000));
    }
  }

  /** Узел сказал «слишком часто»: режем скорость вдвое и берём паузу. */
  penalize(retryAfterMs?: number): void {
    this.currentRps = Math.max(this.minRps, this.currentRps / 2);
    this.tokens = 0;
    this.consecutiveOk = 0;
    this.backoffUntil = Date.now() + (retryAfterMs ?? 1000);
  }

  /** Долгая серия успехов — осторожно возвращаем скорость. */
  reward(): void {
    if (this.currentRps >= this.maxRps) return;
    if (++this.consecutiveOk < 50) return;
    this.consecutiveOk = 0;
    this.currentRps = Math.min(this.maxRps, this.currentRps * 1.25);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
