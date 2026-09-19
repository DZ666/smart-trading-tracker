import { Queue, Worker, type JobsOptions, type Processor, type WorkerOptions } from "bullmq";
import { Redis } from "ioredis";
import { config } from "@stt/config";
import type { SignalKind } from "@stt/core";

export const QUEUE = {
  ENTRY: "stt.entry",
  EXIT: "stt.exit",
} as const;

/**
 * Раздел 7 ТЗ: задача ставится с приоритетом по рангу кластера.
 * В BullMQ меньшее число — выше приоритет, поэтому ранг 1 даёт 1.
 */
export interface EntryJob {
  signalId: number | null;
  clusterId: string;
  clusterRank: number;
  mint: string;
  kind: SignalKind;
  /** момент транзакции кластера, не момент постановки в очередь */
  detectedAtMs: number;
  bundleSupplyPct: number | null;
  medianDevExitMultiple: number;
  medianTimeToPeakSec: number;
}

/**
 * Раздел 8 ТЗ: выход по сигналу кластера — отдельный горячий путь.
 * Продажа ставится с максимальным приоритетом, минуя обычные проверки.
 * Разница между 200 мс и 2 секундами здесь и есть вся прибыль стратегии.
 */
export type ExitTrigger =
  | "cluster_sell"
  | "cluster_transfer"
  | "target_multiple"
  | "return_principal"
  | "time_stop"
  | "trailing_stop"
  | "stop_loss"
  | "liquidity_drop"
  | "manual_close_all";

export interface ExitJob {
  positionId: number;
  mint: string;
  trigger: ExitTrigger;
  /** доля позиции к продаже: 1 — вся */
  fraction: number;
  detectedAtMs: number;
}

export const EXIT_PRIORITY: Record<ExitTrigger, number> = {
  cluster_sell: 1,
  cluster_transfer: 1,
  liquidity_drop: 1,
  manual_close_all: 1,
  return_principal: 2,
  target_multiple: 2,
  time_stop: 3,
  trailing_stop: 3,
  stop_loss: 3,
};

let connection: Redis | null = null;

export function redis(url = config().redisUrl): Redis {
  connection ??= new Redis(url, { maxRetriesPerRequest: null });
  return connection;
}

export async function closeRedis(): Promise<void> {
  await connection?.quit();
  connection = null;
}

export function entryQueue(): Queue<EntryJob> {
  return new Queue<EntryJob>(QUEUE.ENTRY, { connection: redis() });
}

export function exitQueue(): Queue<ExitJob> {
  return new Queue<ExitJob>(QUEUE.EXIT, { connection: redis() });
}

export const DEFAULT_JOB_OPTS: JobsOptions = {
  removeOnComplete: { count: 5000 },
  removeOnFail: { count: 5000 },
  attempts: 1, // ретраи исполнения — забота исполнителя, а не очереди
};

export function makeWorker<T>(
  name: string,
  processor: Processor<T>,
  opts: Partial<WorkerOptions> = {},
): Worker<T> {
  return new Worker<T>(name, processor, { connection: redis(), concurrency: 4, ...opts });
}
