import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { getPool } from "./db-facade.js";

const IDLE_MS = 30_000;

/**
 * Миграция токена — главный признак серьёзной команды (migration_rate,
 * раздел 6). Определяем по факту: первая сделка по минту на площадке,
 * отличной от той, где он создан.
 *
 * Токены с launchpad = 'unknown' пропускаем: площадка создания
 * неизвестна, сравнивать venue не с чем, и любая сделка ложно
 * засчитывалась бы как миграция.
 */
@Injectable()
export class MigrationWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(MigrationWorker.name);
  private running = false;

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
        const { rowCount } = await getPool().query(
          `UPDATE token t
              SET migrated_at = sub.first_at, migrated_to = sub.venue
             FROM (
               SELECT tr.mint,
                      MIN(tr.block_time) AS first_at,
                      (ARRAY_AGG(tr.venue ORDER BY tr.block_time))[1] AS venue
                 FROM trade tr
                 JOIN token tk ON tk.mint = tr.mint
                WHERE tk.migrated_at IS NULL
                  AND tk.launchpad <> 'unknown'
                  AND tr.venue <> tk.launchpad
                GROUP BY tr.mint
             ) sub
            WHERE t.mint = sub.mint AND t.migrated_at IS NULL`,
        );
        if (rowCount) this.log.log(`отмечено мигрировавших токенов: ${rowCount}`);
      } catch (err) {
        this.log.error(`детект миграций упал: ${String(err)}`);
      }
      await new Promise((r) => setTimeout(r, IDLE_MS));
    }
  }
}
