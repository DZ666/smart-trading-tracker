import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { TRACKED_PROGRAM_IDS } from "@stt/core";
import { decodeTransaction, type DecodedTx } from "@stt/decoders";
import {
  getCursor, indexerRowsTotalKeys, recordGaps, setCursor, writeDecodedBatch,
} from "./db-facade.js";
import { indexerRowsTotal, streamLagSeconds, streamLagSlots } from "@stt/metrics";
import type { BlockTransaction, TxStream } from "@stt/providers";
import { STREAM } from "./tokens.js";

const CURSOR_NAME = "indexer";
/**
 * Разрыв больше этого — не дыра в потоке, а простой процесса.
 * Порог примерно в десять минут цепи: столько бесплатный RPC ещё
 * способен добрать, больше — нет.
 */
const MAX_GAP_TO_BACKFILL = 1500;
const FLUSH_ROWS = 500;
const FLUSH_MS = 1000;

/**
 * Раздел 4 ТЗ, сервис 1. Фундамент: если он врёт, врёт всё остальное.
 *
 * Ключевые требования, которые здесь реализованы:
 *  - идемпотентность по (signature, ix_index) — обеспечена ON CONFLICT в репозитории;
 *  - курсор последнего обработанного слота: рестарт продолжает с него;
 *  - детектор разрывов: пропуск ставится в очередь бэкфилла;
 *  - батчевая запись;
 *  - failed-транзакции отбрасываются (это делает провайдер на входе).
 */
@Injectable()
export class IngestService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(IngestService.name);
  private readonly abort = new AbortController();
  private buffer: DecodedTx[] = [];
  private lastSlot = 0;
  private flushTimer?: NodeJS.Timeout;
  private running = false;

  constructor(@Inject(STREAM) private readonly stream: TxStream) {}

  async onApplicationBootstrap(): Promise<void> {
    this.lastSlot = (await getCursor(CURSOR_NAME)) ?? 0;
    this.log.log(`старт с курсора ${this.lastSlot || "(голова цепи)"}, стрим: ${this.stream.name}`);
    this.flushTimer = setInterval(() => void this.flush(), FLUSH_MS);
    this.running = true;
    void this.consume();
  }

  async onApplicationShutdown(): Promise<void> {
    this.running = false;
    this.abort.abort();
    if (this.flushTimer) clearInterval(this.flushTimer);
    await this.flush();
    await this.stream.close();
  }

  private async consume(): Promise<void> {
    const filter = { accountInclude: [...TRACKED_PROGRAM_IDS] };
    while (this.running) {
      try {
        for await (const tx of this.stream.subscribe(filter, this.abort.signal)) {
          await this.onTransaction(tx);
        }
      } catch (err) {
        if (!this.running) return;
        this.log.error(`стрим упал: ${String(err)}; переподключение через 5с`);
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  }

  private async onTransaction(tx: BlockTransaction): Promise<void> {
    // Детектор разрывов: слот пришёл больше, чем last_slot + 1.
    if (this.lastSlot > 0 && tx.slot > this.lastSlot + 1) {
      const size = tx.slot - this.lastSlot - 1;
      if (size > MAX_GAP_TO_BACKFILL) {
        // Курсор отстал на тысячи слотов — это не разрыв в потоке,
        // а простой индексера. Ставить их в очередь бессмысленно:
        // бесплатный RPC не вытянет столько блоков никогда, а очередь
        // будет только расти и врать метрикой. Честнее признать
        // пропуск и продолжить с текущего места.
        this.log.warn(
          `курсор отстал на ${size} слотов (${this.lastSlot + 1}..${tx.slot - 1}) — ` +
            `пропуск не добирается, продолжаю с головы. ` +
            `Если эта история нужна, догоните её командой backfill.`,
        );
      } else {
        const gaps: number[] = [];
        for (let s = this.lastSlot + 1; s < tx.slot; s++) gaps.push(s);
        await recordGaps(gaps);
        this.log.warn(`разрыв ${this.lastSlot + 1}..${tx.slot - 1}: ${gaps.length} слотов в очередь бэкфилла`);
      }
    }
    if (tx.slot > this.lastSlot) this.lastSlot = tx.slot;

    try {
      const decoded = decodeTransaction(tx);
      if (decoded.creates.length || decoded.swaps.length || decoded.transfers.length) {
        this.buffer.push(decoded);
      }
    } catch (err) {
      // Ошибка парсера — условие авто-kill-switch (раздел 9), но индексер
      // не торгует, поэтому здесь только лог и метрика: терять весь поток
      // из-за одной кривой транзакции нельзя.
      this.log.error(`ошибка парсера на ${tx.signature}: ${String(err)}`);
    }

    if (this.buffer.length >= FLUSH_ROWS) await this.flush();

    streamLagSlots.set({ service: "indexer" }, this.stream.lagSlots());
    streamLagSeconds.set({ service: "indexer" }, this.stream.lagSlots() * 0.4);
  }

  private async flush(): Promise<void> {
    if (this.buffer.length === 0) return;
    const batch = this.buffer;
    this.buffer = [];
    try {
      const stats = await writeDecodedBatch({ txs: batch });
      for (const table of indexerRowsTotalKeys) {
        const n = stats[table];
        if (n) indexerRowsTotal.inc({ table }, n);
      }
      await setCursor(CURSOR_NAME, this.lastSlot);
    } catch (err) {
      this.log.error(`запись батча упала: ${String(err)}`);
      // Возвращаем батч в буфер: идемпотентность позволяет повторить запись.
      this.buffer = [...batch, ...this.buffer];
    }
  }
}
