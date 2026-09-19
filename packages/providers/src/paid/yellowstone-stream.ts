import type { BlockTransaction, StreamFilter, TxStream } from "../types.js";

/**
 * Платный модуль (раздел 11 ТЗ): Yellowstone gRPC от Helius или Triton.
 * Зависимость @triton-one/yellowstone-grpc намеренно НЕ в package.json:
 * бесплатный контур должен ставиться и собираться без неё.
 * Включение: pnpm add @triton-one/yellowstone-grpc + STREAM_PROVIDER=yellowstone.
 */
export class YellowstoneStream implements TxStream {
  readonly name = "yellowstone";
  readonly isPaid = true;
  private lag = 0;

  constructor(private readonly opts: { endpoint: string; token?: string }) {}

  // eslint-disable-next-line @typescript-eslint/require-await
  async updateFilter(_filter: StreamFilter): Promise<void> {
    throw new YellowstoneNotInstalledError();
  }

  lagSlots(): number {
    return this.lag;
  }

  async close(): Promise<void> {}

  // eslint-disable-next-line require-yield
  async *subscribe(_filter: StreamFilter, _signal?: AbortSignal): AsyncIterable<BlockTransaction> {
    throw new YellowstoneNotInstalledError(this.opts.endpoint);
  }
}

export class YellowstoneNotInstalledError extends Error {
  constructor(endpoint?: string) {
    super(
      `Yellowstone gRPC не подключён${endpoint ? ` (endpoint: ${endpoint})` : ""}. ` +
        `Это платный модуль: установите @triton-one/yellowstone-grpc и реализуйте адаптер, ` +
        `либо оставьте STREAM_PROVIDER=polling.`,
    );
    this.name = "YellowstoneNotInstalledError";
  }
}
