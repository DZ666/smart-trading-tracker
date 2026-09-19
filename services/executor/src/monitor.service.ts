import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { config } from "@stt/config";
import { openPositions, updatePeak } from "@stt/db";
import { DEFAULT_JOB_OPTS, exitQueue, EXIT_PRIORITY } from "@stt/queue";
import { planExit, type PositionView } from "./exit-rules.js";
import { PositionService } from "./position.service.js";

const TICK_MS = 1000;

/**
 * Раздел 8 ТЗ: отдельный воркер тикает раз в секунду по всем открытым
 * позициям. Приоритетная реакция на транзакции кластера живёт не здесь,
 * а в трекере — он ставит задачу в очередь выхода напрямую, минуя этот
 * цикл. Разница между 200 мс и 2 секундами и есть вся прибыль стратегии,
 * а секундный тик такой разницы не даёт.
 */
@Injectable()
export class MonitorService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(MonitorService.name);
  private readonly cfg = config();
  private readonly queue = exitQueue();
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(private readonly positions: PositionService) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.tick(), TICK_MS);
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.queue.close();
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const p of await openPositions()) {
        if (p.state !== "open" || p.tokenAmount <= 0n || !p.entryPrice) continue;

        const market = await this.positions.market(p.mint, p.openedAt);
        if (!market) continue;
        if (market.price > (p.peakPrice ?? 0n)) await updatePeak(p.id, market.price);

        const view: PositionView = {
          id: p.id,
          entryPrice: p.entryPrice,
          peakPrice: market.price > (p.peakPrice ?? 0n) ? market.price : (p.peakPrice ?? market.price),
          tokenAmount: p.tokenAmount,
          entrySol: p.entrySol,
          realizedPnlSol: p.realizedPnlSol,
          openedAtMs: p.openedAt?.getTime() ?? Date.now(),
          levelsDone: await this.positions.levelsDone(p.id),
        };

        const action = planExit(
          view,
          { price: market.price, liquidityRatio: market.liquidityRatio, nowMs: Date.now() },
          await this.positions.clusterParams(p.clusterId),
          this.cfg.exit,
        );
        if (!action) continue;

        this.log.log(`правило ${action.trigger} по ${p.mint}: ${action.note}`);
        await this.queue.add(
          "exit",
          { positionId: p.id, mint: p.mint, trigger: action.trigger, fraction: action.fraction, detectedAtMs: Date.now() },
          { ...DEFAULT_JOB_OPTS, priority: EXIT_PRIORITY[action.trigger] },
        );
      }
    } catch (err) {
      this.log.error(`тик монитора упал: ${String(err)}`);
    } finally {
      this.busy = false;
    }
  }
}
