import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { DEFAULT_ROLE_THRESHOLDS } from "@stt/core";
import { computeRolesForToken, tokensAwaitingRoles } from "./db-facade.js";

/** Через сколько слотов после создания считаем роли: бандл уже отработал. */
const MIN_SLOT_AGE = 150;
const BATCH = 50;
const IDLE_MS = 5000;
const BATCH_PAUSE_MS = 250;
const REPORT_MS = 60_000;

/**
 * Раздел 4 ТЗ: разметка ролей — отдельный воркер того же сервиса,
 * срабатывает через N слотов после создания токена.
 * Раньше — не увидим весь бандл, позже — в выборку налезет органика.
 */
@Injectable()
export class RolesWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(RolesWorker.name);
  private running = false;
  private processed = 0;
  private wallets = 0;
  private lastReport = 0;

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
        const tokens = await tokensAwaitingRoles(MIN_SLOT_AGE, BATCH);
        if (tokens.length === 0) {
          await new Promise((r) => setTimeout(r, IDLE_MS));
          continue;
        }
        let marked = 0;
        for (const t of tokens) marked += await computeRolesForToken(t.mint, DEFAULT_ROLE_THRESHOLDS);

        this.processed += tokens.length;
        this.wallets += marked;
        // Отчитываемся раз в минуту, а не на каждый батч: при разборе
        // накопленной истории батчи идут сплошным потоком, и построчный
        // лог топит всё остальное, ничего при этом не сообщая.
        const now = Date.now();
        if (now - this.lastReport >= REPORT_MS) {
          this.log.log(`роли: ${this.processed} токенов, ${this.wallets} кошельков`);
          this.processed = 0;
          this.wallets = 0;
          this.lastReport = now;
        }

        // Пауза между батчами: воркер догоняет накопленное, а не
        // соревнуется с живым потоком за соединения к БД.
        await new Promise((r) => setTimeout(r, BATCH_PAUSE_MS));
      } catch (err) {
        this.log.error(`разметка ролей упала: ${String(err)}`);
        await new Promise((r) => setTimeout(r, IDLE_MS));
      }
    }
  }
}
