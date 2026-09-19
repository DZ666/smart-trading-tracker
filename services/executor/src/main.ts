import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { config, ENV_FILE } from "@stt/config";
import { closePool } from "@stt/db";
import { startMetricsServer } from "@stt/metrics";
import { closeRedis } from "@stt/queue";
import { AppModule } from "./app.module.js";
import { ReconcileService } from "./reconcile.service.js";

const METRICS_PORT = Number(process.env["EXECUTOR_METRICS_PORT"] ?? 9103);

async function bootstrap(): Promise<void> {
  const cfg = config();
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ["log", "warn", "error"] });
  app.enableShutdownHooks();

  // Раздел 9 ТЗ: торговый процесс не слушает порты наружу.
  // Метрики отдаём только на loopback — Prometheus живёт рядом.
  const metrics = startMetricsServer(METRICS_PORT, "127.0.0.1");
  Logger.log(
    ENV_FILE ? `конфиг: ${ENV_FILE}` : "конфиг: .env не найден, работаем на дефолтах",
    "Executor",
  );
  Logger.log(`режим ${cfg.mode}; метрики на 127.0.0.1:${METRICS_PORT}/metrics`, "Executor");

  // Сверка состояния до начала торговли: расхождение = не стартуем.
  const ok = await app.get(ReconcileService).run();
  if (!ok) {
    Logger.error("сверка балансов не пройдена — автоторговля остановлена", "Executor");
  }

  const shutdown = async (signal: string): Promise<void> => {
    Logger.log(`получен ${signal}`, "Executor");
    metrics.close();
    await app.close();
    await closeRedis();
    await closePool();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

bootstrap().catch((err: unknown) => {
  Logger.error(String(err), "Executor");
  process.exit(1);
});
