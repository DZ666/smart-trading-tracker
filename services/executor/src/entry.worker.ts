import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { Alerts } from "@stt/alerts";
import { config } from "@stt/config";
import { formatSol } from "@stt/core";
import { closePosition, markPositionOpen, openPosition, recordExecution, setPositionState } from "@stt/db";
import { redis, makeWorker, QUEUE, type EntryJob } from "@stt/queue";
import { PositionService } from "./position.service.js";
import { RiskService } from "./risk.service.js";
import { ALERTS } from "./tokens.js";
import { TradeExecutorService } from "./trade-executor.service.js";

/**
 * Вход в позицию (раздел 8 ТЗ).
 *
 * Порядок шагов — из ТЗ буквально, и первый шаг важнее, чем кажется:
 * поздний вход в мемкоин хуже, чем отсутствие входа, поэтому сигнал
 * старше SIGNAL_MAX_AGE_MS отбрасывается с записью причины, а не
 * исполняется «раз уж пришло».
 */
@Injectable()
export class EntryWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(EntryWorker.name);
  private readonly cfg = config();
  private worker?: ReturnType<typeof makeWorker<EntryJob>>;

  constructor(
    private readonly executor: TradeExecutorService,
    private readonly risk: RiskService,
    private readonly positions: PositionService,
    @Inject(ALERTS) private readonly alerts: Alerts,
  ) {}

  onApplicationBootstrap(): void {
    this.worker = makeWorker<EntryJob>(QUEUE.ENTRY, (job) => this.handle(job.data), { concurrency: 2 });
    this.log.log(`воркер входа запущен, режим ${this.cfg.mode}`);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.worker?.close();
  }

  private async handle(job: EntryJob): Promise<void> {
    const ageMs = Date.now() - job.detectedAtMs;
    if (ageMs > this.cfg.execution.signalMaxAgeMs) {
      this.log.warn(`сигнал по ${job.mint} протух (${ageMs} мс) — пропуск`);
      return;
    }

    const decision = await this.risk.checkBuy(this.cfg.risk.maxPosition);
    if (!decision.allowed) {
      this.log.warn(`вход в ${job.mint} отклонён риск-контуром: ${decision.reason}`);
      return;
    }

    // Блокировка на минт: две задачи по одному токену не должны
    // купить дважды, даже если сигналы пришли от разных кластеров.
    const lock = await redis().set(`lock:buy:${job.mint}`, "1", "EX", 60, "NX");
    if (lock !== "OK") {
      this.log.warn(`по ${job.mint} уже идёт вход — пропуск`);
      return;
    }

    const positionId = await openPosition({
      mint: job.mint,
      signalId: job.signalId,
      clusterId: job.clusterId,
      mode: this.cfg.mode,
    });
    if (positionId === null) {
      this.log.warn(`по ${job.mint} уже есть открытая позиция`);
      await redis().del(`lock:buy:${job.mint}`);
      return;
    }

    try {
      await this.buyWithRetries(positionId, job, decision.size);
    } finally {
      await redis().del(`lock:buy:${job.mint}`);
    }
  }

  private async buyWithRetries(positionId: number, job: EntryJob, size: bigint): Promise<void> {
    const maxAttempts = this.positions.maxAttempts("buy");
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const fill = await this.executor.buy(job.mint, size, attempt);

      await recordExecution({
        positionId, kind: "buy", attempt,
        signature: fill.signature,
        requestedSol: size,
        filledSol: fill.solAmount,
        tokenAmount: fill.tokenAmount,
        slippageBps: fill.slippageBps,
        feeSol: fill.feeSol,
        status: fill.status,
        error: fill.error,
      });

      if (fill.status === "confirmed") {
        await markPositionOpen(positionId, {
          entryPrice: fill.price,
          entrySol: fill.solAmount,
          tokenAmount: fill.tokenAmount,
        });
        await this.risk.autoKill.onExecution(true);
        await this.alerts.notify("info", "Вход", [
          `${job.mint}`,
          `кластер ${job.clusterId} (ранг ${job.clusterRank}, сигнал ${job.kind})`,
          `${formatSol(fill.solAmount)} SOL, проскальзывание ${fill.slippageBps ?? "?"} bps`,
        ]);
        return;
      }

      if (fill.status === "skipped") {
        // dry-run: позиция не открывается, помечаем и выходим.
        await setPositionState(positionId, "closed");
        await closePosition(positionId, "dry-run");
        return;
      }

      await this.risk.autoKill.onExecution(false);
      this.log.warn(`покупка ${job.mint}, попытка ${attempt}/${maxAttempts}: ${fill.error}`);
    }

    await setPositionState(positionId, "failed");
    await this.alerts.notify("warn", "Вход не удался", [job.mint, `после ${maxAttempts} попыток`]);
  }
}
