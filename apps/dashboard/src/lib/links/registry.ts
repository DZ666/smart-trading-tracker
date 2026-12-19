import { loadServiceSet, refreshHubs } from "./hubs";
import { resetRateLimit } from "./rpc";
import { Walk } from "./walk";
import {
  createRun, finishRun, loadSnapshot, reopenRun, runParams, runRoot,
  saveSnapshot, updateProgress,
  type RunParams, type RunProgress,
} from "./store";

/**
 * Реестр идущих обходов.
 *
 * Долгое выполнение допустимо — это исследование, не торговля, поэтому
 * задача живёт в процессе дашборда, а прогресс параллельно пишется в
 * базу: страница опрашивает её и переживает перезагрузку вкладки.
 * Очередь задач не нужна, обходов одновременно единицы.
 */

interface Entry {
  walk: Walk;
  promise: Promise<void>;
  lastFlush: number;
}

declare global {
  // eslint-disable-next-line no-var
  var __sttLinkRuns: Map<string, Entry> | undefined;
}

const runs = (): Map<string, Entry> => (globalThis.__sttLinkRuns ??= new Map());

export const DEFAULT_PARAMS: RunParams = {
  mode: "full",
  branchTopK: 3,
  branchMinShare: 0.05,
  maxDepth: 3,
  hubThreshold: 40,
  sigLimitPerAddress: 300,
  maxAddresses: 250,
  since: null,
  until: null,
  collapseTransit: true,
};

/**
 * Быстрый разбор: узкое русло, но глубоко.
 *
 * Полный обход отвечает на вопрос «кто вообще связан», быстрый — на
 * вопрос «куда в итоге ушли деньги». Второй нужен первым: посмотреть
 * скелет за полминуты и решить, стоит ли платить за полный.
 */
export const QUICK_PARAMS: RunParams = {
  mode: "quick",
  branchTopK: 3,
  branchMinShare: 0.05,
  maxDepth: 10,
  hubThreshold: 25,
  sigLimitPerAddress: 120,
  maxAddresses: 60,
  since: null,
  until: null,
  collapseTransit: true,
};

const FLUSH_MS = 1500;

/** Троттлинг записи прогресса — общий для старта и продолжения. */
function progressWriter(runId: string): (p: RunProgress) => void {
  let lastFlush = 0;
  return (p) => {
    const now = Date.now();
    if (now - lastFlush < FLUSH_MS) return;
    lastFlush = now;
    void updateProgress(runId, p).catch(() => undefined);
  };
}

/**
 * Сколько обходов разрешаем одновременно.
 *
 * Обход занимает и соединения к базе, и общий лимит запросов к RPC.
 * Несколько параллельных не ускоряют работу, а делят один и тот же
 * темп и мешают друг другу — при этом каждый брошенный запуск
 * продолжает крутиться в фоне, пока процесс жив.
 */
const MAX_CONCURRENT = 2;

/** Останавливает самые старые обходы, если их накопилось слишком много. */
function enforceConcurrency(): void {
  const live = [...runs().entries()].filter(([, e]) => !e.walk.cancelled);
  if (live.length < MAX_CONCURRENT) return;
  for (const [, entry] of live.slice(0, live.length - MAX_CONCURRENT + 1)) {
    entry.walk.cancelled = true;
  }
}

export async function startRun(root: string, override: Partial<RunParams>): Promise<string> {
  enforceConcurrency();
  resetRateLimit();
  const base = override.mode === "quick" ? QUICK_PARAMS : DEFAULT_PARAMS;
  const params: RunParams = { ...base, ...override };
  const runId = await createRun(root, params);

  // Справочник перекрёстков читается один раз на запуск: он меняется
  // только после обхода, а лишний SQL на каждый узел ни к чему.
  const services = await loadServiceSet().catch(() => new Map());
  const walk = new Walk(root, params, progressWriter(runId), services);

  const promise = (async () => {
    try {
      await walk.run();
      const snap = walk.snapshot();
      await saveSnapshot(runId, snap.nodes, snap.edges);
      await updateProgress(runId, snap.progress);
      await finishRun(runId, walk.cancelled ? "cancelled" : "done");
      // Пересчёт частот после обхода: этот запуск — новое наблюдение,
      // и следующий уже пойдёт с уточнённым справочником.
      await refreshHubs().catch(() => undefined);
    } catch (err) {
      const snap = walk.snapshot();
      // Частичный результат ценнее пустого: 429 на середине обхода —
      // обычное дело, а уже найденное показать можно.
      await saveSnapshot(runId, snap.nodes, snap.edges).catch(() => undefined);
      await finishRun(runId, "failed", (err as Error).message);
    }
  })();

  runs().set(runId, { walk, promise, lastFlush: 0 });
  return runId;
}

/**
 * Продолжение уже завершённого обхода.
 *
 * Обход обрывается не потому, что связи кончились, а потому что упёрся
 * в бюджет адресов или в глубину — и тогда крайние узлы выглядят
 * конечными, хотя деньги шли дальше. Продолжение поднимает потолки и
 * дообходит нераскрытое, сохраняя уже собранный граф: начинать заново
 * значило бы выбросить тысячи уже сделанных запросов.
 *
 * Если обход больше не в памяти (сервер перезапускали), состояние
 * восстанавливается из снимка.
 */
export async function resumeRun(
  runId: string,
  extra: { addAddresses?: number; addDepth?: number },
): Promise<{ queued: number } | null> {
  const stored = await runParams(runId);
  const root = await runRoot(runId);
  if (!stored || !root) return null;
  resetRateLimit();

  const params: RunParams = {
    ...DEFAULT_PARAMS,
    ...stored,
    maxAddresses: stored.maxAddresses + (extra.addAddresses ?? 500),
    maxDepth: stored.maxDepth + (extra.addDepth ?? 0),
  };

  let entry = runs().get(runId);

  if (!entry) {
    const snapshot = await loadSnapshot(runId);
    if (snapshot.nodes.length === 0) return null;

    const services = await loadServiceSet().catch(() => new Map());
    const walk = new Walk(root, params, progressWriter(runId), services);
    walk.hydrate(snapshot.nodes, snapshot.edges);
    entry = { walk, promise: Promise.resolve(), lastFlush: 0 };
    runs().set(runId, entry);
  } else {
    await entry.promise;
  }

  const walk = entry.walk;
  await reopenRun(runId);

  const promise = (async () => {
    try {
      const queued = await walk.resume(params);
      const snap = walk.snapshot();
      await saveSnapshot(runId, snap.nodes, snap.edges);
      await updateProgress(runId, snap.progress);
      await finishRun(runId, walk.cancelled ? "cancelled" : "done");
      await refreshHubs().catch(() => undefined);
      return queued;
    } catch (err) {
      const snap = walk.snapshot();
      await saveSnapshot(runId, snap.nodes, snap.edges).catch(() => undefined);
      await finishRun(runId, "failed", (err as Error).message);
      return 0;
    }
  })();

  runs().set(runId, { walk, promise: promise.then(() => undefined), lastFlush: 0 });
  return { queued: walk.pendingCount() };
}

export function cancelRun(runId: string): boolean {
  const entry = runs().get(runId);
  if (!entry) return false;
  entry.walk.cancelled = true;
  return true;
}

/** Ручное раскрытие свёрнутого узла на N уровней. */
export async function expandNode(runId: string, address: string, levels: number): Promise<boolean> {
  const entry = runs().get(runId);
  if (!entry) return false;
  await entry.promise;
  await entry.walk.expand(address, levels);
  const snap = entry.walk.snapshot();
  await saveSnapshot(runId, snap.nodes, snap.edges);
  await updateProgress(runId, snap.progress);
  return true;
}

export const isLive = (runId: string): boolean => runs().has(runId);
