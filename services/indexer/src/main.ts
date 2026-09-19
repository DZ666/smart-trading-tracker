import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { startMetricsServer } from "@stt/metrics";
import { AppModule } from "./app.module.js";
import { closePool } from "./db-facade.js";

const METRICS_PORT = Number(process.env["INDEXER_METRICS_PORT"] ?? 9101);

async function bootstrap(): Promise<void> {
  // Индексер не обслуживает HTTP-запросы: это фоновый процесс,
  // поэтому application context, а не полноценное приложение.
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ["log", "warn", "error"],
  });
  app.enableShutdownHooks();

  const metrics = startMetricsServer(METRICS_PORT, "0.0.0.0");
  Logger.log(`метрики на :${METRICS_PORT}/metrics`, "Indexer");

  const shutdown = async (signal: string): Promise<void> => {
    Logger.log(`получен ${signal}, останавливаюсь`, "Indexer");
    metrics.close();
    await app.close();
    await closePool();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

bootstrap().catch((err: unknown) => {
  Logger.error(String(err), "Indexer");
  process.exit(1);
});
