import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { decodeTransaction } from "@stt/decoders";
import { gapQueueSize } from "@stt/metrics";
import type { RpcProvider } from "@stt/providers";
import { markGapFilled, pendingGapCount, takeGaps, writeDecodedBatch } from "./db-facade.js";
import { RPC } from "./tokens.js";

const BATCH = 1;
const IDLE_MS = 10000;

/**
 * Раздел 4 ТЗ: пропущенные слоты добираются обычным RPC getBlock.
 * Отдельный воркер, потому что бэкфилл не должен тормозить живой поток:
 * индексеру важна полнота, но не любой ценой для latency.
 */
@Injectable()
export class BackfillService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(BackfillService.name);
  private running = false;

  constructor(@Inject(RPC) private readonly rpc: RpcProvider) {}

  onApplicationBootstrap(): void {
    this.running = true;
    void this.loop();
  }

  onApplicationShutdown(): void {
    this.running = false;
  }

 private async loop(): Promise<void> {
    while (this.running) {
      try {
        gapQueueSize.set(await pendingGapCount());
        const slots = await takeGaps(BATCH);
        if (slots.length === 0) {
          await new Promise((r) => setTimeout(r, IDLE_MS));
          continue;
        }
        for (const slot of slots) {
          await this.fillSlot(slot);
          // 👇 Искусственная пауза 3 секунды после каждого вызова getBlock,
          // чтобы бесплатный тариф Shyft успевал сбрасывать секундные лимиты (Rate Limits)
          await new Promise((r) => setTimeout(r, 3000));
        }
      } catch (err) {
        // Узел перегружен — отступаем надолго. Бэкфилл никуда не спешит
        // по определению, а конкуренция с живым потоком за лимиты узла
        // вредит именно потоку.
        this.log.warn(`бэкфилл отступает: ${String(err)}`);
        await new Promise((r) => setTimeout(r, IDLE_MS * 10));
      }
    }
  }

  async fillSlot(slot: number): Promise<number> {
    const txs = await this.rpc.getBlock(slot);
    if (txs === null) {
      // Пропущенный слот — это норма для Solana, а не потеря данных.
      await markGapFilled(slot);
      return 0;
    }
    const decoded = txs.map((tx) => decodeTransaction(tx))
      .filter((d) => d.creates.length || d.swaps.length || d.transfers.length);
    if (decoded.length) await writeDecodedBatch({ txs: decoded });
    await markGapFilled(slot);
    return decoded.length;
  }
}
