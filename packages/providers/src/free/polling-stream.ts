import type { BlockTransaction, RpcProvider, StreamFilter, TxStream } from "../types.js";

/**
 * Бесплатный стрим: опрос getBlock по голове цепи.
 * Медленнее gRPC на сотни миллисекунд — для индексера (раздел 4, где важна
 * полнота) годится, для live-трекера (раздел 7, бюджет 300 мс) — нет.
 * Поэтому в live выключается заменой STREAM_PROVIDER=yellowstone.
 *
 * Темп задаёт не фиксированная пауза, а RateLimiter внутри провайдера:
 * он сам снижает скорость на 429 и восстанавливает её на серии успехов.
 * Фиксированная пауза здесь была бы хуже в обе стороны — на слабом узле
 * всё равно ловили бы 429, на хорошем ползли бы вдвое медленнее нужного.
 */
export class PollingBlockStream implements TxStream {
  readonly name = "polling";
  readonly isPaid = false;
  private filter: StreamFilter = { accountInclude: [] };
  private include = new Set<string>();
  private head = 0;
  private cursor = 0;
  private closed = false;
  private failures = 0;
  private lastError: unknown = null;

  constructor(
    private readonly rpc: RpcProvider,
    private readonly opts: { pollIntervalMs?: number; startSlot?: number; maxBehind?: number } = {},
  ) {
    this.cursor = opts.startSlot ?? 0;
  }

  async updateFilter(filter: StreamFilter): Promise<void> {
    this.filter = filter;
    this.include = new Set(filter.accountInclude);
  }

  lagSlots(): number {
    return Math.max(0, this.head - this.cursor);
  }

  /** Сколько блоков подряд не удалось прочитать. Ноль — всё в порядке. */
  consecutiveFailures(): number {
    return this.failures;
  }

  lastFailure(): unknown {
    return this.lastError;
  }

  async close(): Promise<void> {
    this.closed = true;
  }

  async *subscribe(filter: StreamFilter, signal?: AbortSignal): AsyncIterable<BlockTransaction> {
    await this.updateFilter(filter);
    const interval = this.opts.pollIntervalMs ?? 400;
    if (this.cursor === 0) this.cursor = await this.rpc.getSlot();

    while (!this.closed && !signal?.aborted) {
      try {
        this.head = await this.rpc.getSlot();
      } catch (err) {
        this.lastError = err;
        await sleep(interval * 2, signal);
        continue;
      }

      if (this.cursor > this.head) {
        await sleep(interval, signal);
        continue;
      }

      // При большом отставании догоняем голову: дыры уходят в slot_gap
      // и добираются бэкфиллом отдельным воркером.
      const maxBehind = this.opts.maxBehind ?? 300;
      if (this.head - this.cursor > maxBehind) this.cursor = this.head - maxBehind;

      const slot = this.cursor;
      let txs: BlockTransaction[] | null;
      try {
        txs = await this.rpc.getBlock(slot);
      } catch (err) {
        // Один блок не достался — пропускаем слот и идём дальше.
        // Ронять подписку из-за этого нельзя: перезапуск стрима стоит
        // дороже пропущенного блока, а пропуск всё равно зафиксируется
        // детектором разрывов у потребителя.
        this.cursor = slot + 1;
        this.failures++;
        this.lastError = err;
        // Небольшая пауза, растущая с числом отказов подряд: если узел
        // лёг совсем, бессмысленно крутить цикл на полной скорости.
        await sleep(Math.min(interval * this.failures, 5000), signal);
        continue;
      }

      this.failures = 0;
      this.cursor = slot + 1;
      if (!txs) continue;

      for (const tx of txs) {
        if (this.include.size === 0 || tx.accountKeys.some((k) => this.include.has(k))) {
          yield tx;
        }
      }
      if (this.head - this.cursor < 2) await sleep(interval, signal);
    }
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      resolve();
    }, { once: true });
  });
}
