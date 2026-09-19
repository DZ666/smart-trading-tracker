import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { closePool } from "@stt/db";
import { startMetricsServer } from "@stt/metrics";
import { closeRedis } from "@stt/queue";
import { AppModule } from "./app.module.js";

const METRICS_PORT = Number(process.env["TRACKER_METRICS_PORT"] ?? 9102);

async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ["log", "warn", "error"] });
  app.enableShutdownHooks();
  const metrics = startMetricsServer(METRICS_PORT, "0.0.0.0");
  Logger.log(`метрики на :${METRICS_PORT}/metrics`, "Tracker");

  const shutdown = async (signal: string): Promise<void> => {
    Logger.log(`получен ${signal}`, "Tracker");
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
  Logger.error(String(err), "Tracker");
  process.exit(1);
});
