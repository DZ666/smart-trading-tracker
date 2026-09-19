import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { Alerts } from "@stt/alerts";
import { formatSol } from "@stt/core";
import { closePosition, openPositions, recordExecution, reducePosition, setPositionState } from "@stt/db";
import { makeWorker, QUEUE, type ExitJob } from "@stt/queue";
import { PositionService } from "./position.service.js";
import { RiskService } from "./risk.service.js";
import { ALERTS } from "./tokens.js";
import { TradeExecutorService } from "./trade-executor.service.js";

/**
 * Выход из позиции (раздел 8 ТЗ).
 *
 * Отдельный воркер с большей конкурентностью, чем у входа: выход никогда
 * не должен ждать, пока освободится слот под покупку. Kill-switch здесь
 * НЕ проверяется — он останавливает покупки, а не продажи, иначе бот
 * застрянет в позициях ровно в тот момент, когда из них надо выходить.
 */
@Injectable()
export class ExitWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(ExitWorker.name);
  private worker?: ReturnType<typeof makeWorker<ExitJob>>;

  constructor(
    private readonly executor: TradeExecutorService,
    private readonly positions: PositionService,
    private readonly risk: RiskService,
    @Inject(ALERTS) private readonly alerts: Alerts,
  ) {}

  onApplicationBootstrap(): void {
    this.worker = makeWorker<ExitJob>(QUEUE.EXIT, (job) => this.handle(job.data), { concurrency: 8 });
    this.log.log("воркер выхода запущен");
  }

  async onApplicationShutdown(): Promise<void> {
    await this.worker?.close();
  }

  private async handle(job: ExitJob): Promise<void> {
    const position = (await openPositions()).find((p) => p.id === job.positionId);
    if (!position || position.tokenAmount <= 0n) return;

    const amount = job.fraction >= 1
      ? position.tokenAmount
      : (position.tokenAmount * BigInt(Math.round(job.fraction * 10_000))) / 10_000n;
    if (amount <= 0n) return;

    await setPositionState(position.id, "closing");
    const maxAttempts = this.positions.maxAttempts("sell");

    for (let i = 1; i <= maxAttempts; i++) {
      const attempt = await this.positions.nextAttempt(position.id, "sell");
      const fill = await this.executor.sell(position.mint, amount, i);

      await recordExecution({
        positionId: position.id, kind: "sell", attempt,
        signature: fill.signature,
        requestedSol: 0n,
        filledSol: fill.solAmount,
        tokenAmount: fill.tokenAmount,
        slippageBps: fill.slippageBps,
        feeSol: fill.feeSol,
        status: fill.status,
        error: fill.error,
      });

      if (fill.status === "confirmed") {
        await reducePosition(position.id, { tokenAmount: amount, solReceived: fill.solAmount });
        await this.risk.autoKill.onExecution(true);

        const full = job.fraction >= 1 || amount >= position.tokenAmount;
        if (full) await closePosition(position.id, job.trigger);
        else await setPositionState(position.id, "open");

        const latency = Date.now() - job.detectedAtMs;
        await this.alerts.notify(full ? "warn" : "info", full ? "Выход" : "Частичный тейк", [
          position.mint,
          `правило: ${job.trigger}`,
          `получено ${formatSol(fill.solAmount)} SOL, задержка ${latency} мс`,
        ]);
        return;
      }

      if (fill.status === "skipped") {
        await setPositionState(position.id, "open");
        return;
      }
      await this.risk.autoKill.onExecution(false);
      this.log.warn(`продажа ${position.mint}, попытка ${i}/${maxAttempts}: ${fill.error}`);
    }

    // Не смогли выйти — это худший сценарий, о нём надо знать сразу.
    await setPositionState(position.id, "open");
    await this.alerts.notify("critical", "ВЫХОД НЕ УДАЛСЯ", [
      position.mint,
      `правило ${job.trigger}, ${maxAttempts} попыток`,
      "позиция осталась открытой",
    ]);
  }
}
