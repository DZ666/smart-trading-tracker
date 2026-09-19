import type { BlockTransaction, RpcProvider, StreamFilter, TxStream } from "../types.js";

/**
 * Бесплатный стрим: опрос getBlock по головe цепи.
 * Медленнее gRPC на сотни миллисекунд — для индексера (раздел 4, где важна
 * полнота) годится, для live-трекера (раздел 7, бюджет 300 мс) — нет.
 * Поэтому в live выключается заменой STREAM_PROVIDER=yellowstone.
 */
export class PollingBlockStream implements TxStream {
  readonly name = "polling";
  readonly isPaid = false;
  private filter: StreamFilter = { accountInclude: [] };
  private include = new Set<string>();
  private head = 0;
  private cursor = 0;
  private closed = false;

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

  async close(): Promise<void> {
    this.closed = true;
  }

  async *subscribe(filter: StreamFilter, signal?: AbortSignal): AsyncIterable<BlockTransaction> {
    await this.updateFilter(filter);
    const interval = this.opts.pollIntervalMs ?? 400;
    if (this.cursor === 0) this.cursor = await this.rpc.getSlot();

    while (!this.closed && !signal?.aborted) {
      this.head = await this.rpc.getSlot();
      if (this.cursor > this.head) {
        await sleep(interval, signal);
        continue;
      }
      // при большом отставании пропускаем хвост — стрим должен догонять голову,
      // дыры уходят в slot_gap и добираются бэкфиллом.
      const maxBehind = this.opts.maxBehind ?? 300;
      if (this.head - this.cursor > maxBehind) this.cursor = this.head - maxBehind;

      const slot = this.cursor;
      const txs = await this.rpc.getBlock(slot);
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
