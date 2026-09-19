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
        const path = config().execution.keypairPath;
        // Ключ читается ровно один раз при старте и только если он нужен.
        return path ? Keypair.fromFile(path) : null;
      },
    },
    QuoteService, SenderService, TradeExecutorService,
    PositionService, RiskService,
    EntryWorker, ExitWorker, MonitorService, ReconcileService, ControlService,
  ],
})
export class AppModule {}
