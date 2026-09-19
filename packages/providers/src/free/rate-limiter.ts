/** Публичные RPC жёстко лимитируют. Простой token bucket, чтобы не ловить 429. */
export class RateLimiter {
  private tokens: number;
  private last = Date.now();

  constructor(private readonly rps: number, private readonly burst = Math.max(1, rps)) {
    this.tokens = this.burst;
  }

  async take(): Promise<void> {
    for (;;) {
      const now = Date.now();
      this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.rps);
      this.last = now;
      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }
      const waitMs = Math.ceil(((1 - this.tokens) / this.rps) * 1000);
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
}
