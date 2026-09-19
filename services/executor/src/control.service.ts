import { Inject, Injectable, Logger, type OnApplicationBootstrap } from "@nestjs/common";
import { Alerts, TelegramBot } from "@stt/alerts";
import { config } from "@stt/config";
import { formatSol } from "@stt/core";
import { getPool, openPositions } from "@stt/db";
import { DEFAULT_JOB_OPTS, exitQueue, EXIT_PRIORITY } from "@stt/queue";
import { ALERTS } from "./tokens.js";
import { RiskService } from "./risk.service.js";

/**
 * Раздел 12.3 ТЗ: Telegram — единственный интерфейс, доступный не из дома.
 * Команды /stop, /close_all, /status плюс сводка PnL раз в сутки.
 */
@Injectable()
export class ControlService implements OnApplicationBootstrap {
  private readonly log = new Logger(ControlService.name);
  private readonly cfg = config();
  private readonly queue = exitQueue();
  private bot: TelegramBot | null = null;

  constructor(
    private readonly risk: RiskService,
    @Inject(ALERTS) private readonly alerts: Alerts,
  ) {}

  onApplicationBootstrap(): void {
    this.bot = TelegramBot.fromConfig({
      stop: () => this.stop(),
      closeAll: () => this.closeAll(),
      status: () => this.risk.statusText(),
    });
    if (!this.bot) {
      this.log.warn("Telegram не настроен: команд и алертов не будет");
      return;
    }
    this.bot.startPolling();
    void this.alerts.notify("info", "Исполнитель запущен", [`режим: ${this.cfg.mode}`]);
    this.scheduleDailySummary();
  }

  async stop(): Promise<string> {
    await this.risk.killSwitch.trip("manual");
    return "Покупки остановлены. Выходы продолжают работать. /close_all чтобы закрыть всё.";
  }

  async closeAll(): Promise<string> {
    const positions = await openPositions();
    for (const p of positions) {
      await this.queue.add(
        "exit",
        { positionId: p.id, mint: p.mint, trigger: "manual_close_all", fraction: 1, detectedAtMs: Date.now() },
        { ...DEFAULT_JOB_OPTS, priority: EXIT_PRIORITY.manual_close_all, lifo: true },
      );
    }
    return `Поставлено на рыночную продажу: ${positions.length} позиций.`;
  }

  private scheduleDailySummary(): void {
    const tick = async (): Promise<void> => {
      try {
        const { rows } = await getPool().query<{ pnl: string; n: string; wins: string }>(
          `SELECT COALESCE(SUM(realized_pnl_sol - entry_sol), 0)::text AS pnl,
                  COUNT(*)::text AS n,
                  COUNT(*) FILTER (WHERE realized_pnl_sol > entry_sol)::text AS wins
             FROM position WHERE closed_at >= now() - interval '24 hours'`,
        );
        const r = rows[0];
        const n = Number(r?.n ?? 0);
        await this.alerts.notify("info", "Сводка за сутки", [
          `сделок: ${n}, прибыльных: ${r?.wins ?? 0}`,
          `PnL: ${formatSol(BigInt(String(r?.pnl ?? "0").split(".")[0] ?? "0"))} SOL`,
        ]);
      } catch (err) {
        this.log.error(`сводка: ${String(err)}`);
      }
    };
    setInterval(() => void tick(), 24 * 3600 * 1000).unref();
  }
}
