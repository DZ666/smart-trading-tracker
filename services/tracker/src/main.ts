import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { config, ENV_FILE } from "@stt/config";
import { closePool } from "@stt/db";
import { startMetricsServer } from "@stt/metrics";
import { closeRedis } from "@stt/queue";
import { AppModule } from "./app.module.js";

const METRICS_PORT = Number(process.env["TRACKER_METRICS_PORT"] ?? 9102);

async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ["log", "warn", "error"] });
  app.enableShutdownHooks();
  const cfg = config();
  Logger.log(
    ENV_FILE ? `конфиг: ${ENV_FILE}` : "конфиг: .env не найден, работаем на дефолтах",
    "Tracker",
  );
  Logger.log(`RPC: ${cfg.rpc.provider}, стрим: ${cfg.stream.provider}`, "Tracker");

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
