import { Module } from "@nestjs/common";
import { Alerts, TelegramBot } from "@stt/alerts";
import { config } from "@stt/config";
import { createRpcProvider } from "@stt/providers";
import { Keypair } from "@stt/wallet";
import { ControlService } from "./control.service.js";
import { EntryWorker } from "./entry.worker.js";
import { ExitWorker } from "./exit.worker.js";
import { MonitorService } from "./monitor.service.js";
import { PositionService } from "./position.service.js";
import { QuoteService } from "./quote.service.js";
import { ReconcileService } from "./reconcile.service.js";
import { RiskService } from "./risk.service.js";
import { SenderService } from "./sender.service.js";
import { ALERTS, KEYPAIR, RPC } from "./tokens.js";
import { TradeExecutorService } from "./trade-executor.service.js";

@Module({
  providers: [
    { provide: RPC, useFactory: () => createRpcProvider() },
    { provide: ALERTS, useFactory: () => new Alerts(TelegramBot.fromConfig()) },
    {
      provide: KEYPAIR,
      useFactory: () => {
        const cfg = config();
        // Ключ нужен ТОЛЬКО для live. В dry-run и paper сделок на цепи
        // нет, подписывать нечего — и держать приватный ключ в памяти
        // процесса незачем. Раздел 9 ТЗ: на кошельке только рабочая
        // сумма, а доступ к нему — минимально возможный.
        if (cfg.mode !== "live") return null;

        const path = cfg.execution.keypairPath;
        if (!path) return null;
        try {
          return Keypair.fromFile(path);
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          throw new Error(
            `TRADING_MODE=live, но ключ кошелька недоступен: ${reason}\n` +
              `  путь: ${path}\n` +
              `  относительный путь считается от папки с .env\n` +
              `  создать: solana-keygen new -o "${path}"`,
          );
        }
      },
    },
    QuoteService, SenderService, TradeExecutorService,
    PositionService, RiskService,
    EntryWorker, ExitWorker, MonitorService, ReconcileService, ControlService,
  ],
})
export class AppModule {}
