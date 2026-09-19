import { Injectable, Logger } from "@nestjs/common";
import { config } from "@stt/config";
import { getPool } from "@stt/db";
import type { ClusterExitParams } from "./exit-rules.js";

export interface MarketSnapshot { price: bigint; liquidityRatio: number }

/**
 * Рыночные данные для правил выхода берём из своей же БД: индексер уже
 * пишет каждую сделку, и последняя цена там появляется раньше, чем её
 * отдаст любой публичный API. Котировка агрегатора нужна только в момент
 * исполнения, а не на каждом тике по каждой позиции.
 */
@Injectable()
export class PositionService {
  private readonly log = new Logger(PositionService.name);
  private readonly cfg = config();

  async market(mint: string, openedAt: Date | null): Promise<MarketSnapshot | null> {
    const { rows } = await getPool().query<{ price: string | null; recent: string; base: string }>(
      `SELECT
         (SELECT price_sol::text FROM trade WHERE mint = $1 ORDER BY block_time DESC, slot DESC LIMIT 1) AS price,
         COALESCE((SELECT SUM(sol_amount) FROM trade
                    WHERE mint = $1 AND block_time > now() - interval '2 minutes'), 0)::text AS recent,
         COALESCE((SELECT SUM(sol_amount) FROM trade
                    WHERE mint = $1 AND block_time BETWEEN $2 AND $2 + interval '2 minutes'), 0)::text AS base`,
      [mint, openedAt ?? new Date(Date.now() - 600_000)],
    );
    const row = rows[0];
    if (!row?.price) return null;

    const recent = Number(row.recent);
    const base = Number(row.base);
    // Ликвидность меряем через объём в сопоставимых окнах: падение объёма
    // в разы — это и есть «из пула вынесли», что бы ни показывал пул.
    const liquidityRatio = base > 0 ? Math.min(1, recent / base) : 1;
    return { price: BigInt(row.price.split(".")[0] ?? "0"), liquidityRatio };
  }

  async clusterParams(clusterId: string | null): Promise<ClusterExitParams> {
    if (!clusterId) return { medianDevExitMultiple: 2, medianTimeToPeakSec: 300 };
    const { rows } = await getPool().query<{ exit_mult: number; t2p: number }>(
      `SELECT median_dev_exit_multiple AS exit_mult, median_time_to_peak_sec AS t2p
         FROM cluster_score WHERE cluster_id = $1 ORDER BY computed_at DESC LIMIT 1`,
      [clusterId],
    );
    const row = rows[0];
    return {
      medianDevExitMultiple: row?.exit_mult && row.exit_mult > 1 ? row.exit_mult : 2,
      medianTimeToPeakSec: row?.t2p && row.t2p > 0 ? row.t2p : 300,
    };
  }

  /** Сколько уровней тейка уже отработало — по подтверждённым продажам. */
  async levelsDone(positionId: number): Promise<number> {
    const { rows } = await getPool().query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM execution
        WHERE position_id = $1 AND kind = 'sell' AND status = 'confirmed'`,
      [positionId],
    );
    return Number(rows[0]?.n ?? 0);
  }

  /** Следующий номер попытки: часть контракта идемпотентности раздела 8. */
  async nextAttempt(positionId: number, kind: "buy" | "sell"): Promise<number> {
    const { rows } = await getPool().query<{ n: string }>(
      "SELECT COALESCE(MAX(attempt), 0)::text AS n FROM execution WHERE position_id = $1 AND kind = $2",
      [positionId, kind],
    );
    return Number(rows[0]?.n ?? 0) + 1;
  }

  maxAttempts(kind: "buy" | "sell"): number {
    return kind === "buy" ? this.cfg.execution.buyMaxAttempts : this.cfg.execution.sellMaxAttempts;
  }

  log_(msg: string): void {
    this.log.log(msg);
  }
}
