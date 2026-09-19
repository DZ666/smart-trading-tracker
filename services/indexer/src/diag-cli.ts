import { ENV_FILE } from "@stt/config";
import { PROGRAM_IDS, PROGRAM_TO_VENUE } from "@stt/core";
import { decodeBase58, decodeTransaction, DISC } from "@stt/decoders";
import { createRpcProvider, JsonRpcProvider } from "@stt/providers";
import type { BlockTransaction } from "@stt/providers";

/**
 * Диагностика индексера: что реально лежит в блоках и что из этого
 * узнают декодеры. Нужна, когда цифры в БД не сходятся с ожиданиями —
 * например, сделок сотни тысяч, а токенов один.
 *
 *   pnpm --filter @stt/indexer diag -- --blocks=5
 */
const KNOWN_DISC = new Map<string, string>([
  [hex(DISC.PUMP_CREATE), "create"],
  [hex(DISC.PUMP_BUY), "buy"],
  [hex(DISC.PUMP_SELL), "sell"],
  [hex(DISC.PUMP_MIGRATE), "migrate"],
]);

function hex(bytes: Uint8Array): string {
  return [...bytes.subarray(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Без явного таймаута зависший запрос выглядит как зависшая программа. */
async function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: нет ответа за ${ms / 1000}с`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer!);
  }
}

function pct(part: number, whole: number): string {
  return whole ? `${((part / whole) * 100).toFixed(1)}%` : "—";
}

async function main(): Promise<void> {
  const blocks = Number(process.argv.find((a) => a.startsWith("--blocks="))?.split("=")[1] ?? 3);
  const rps = Number(process.argv.find((a) => a.startsWith("--rps="))?.split("=")[1] ?? 2);

  // Диагностика ходит в тот же узел, что и работающий индексер, и делит
  // с ним один лимит. Поэтому берём заведомо скромную скорость: задача
  // здесь — посмотреть на данные, а не догнать голову цепи.
  const base = createRpcProvider();
  const rpc = base instanceof JsonRpcProvider ? base.withRateLimit(rps) : base;

  const head = await withTimeout(rpc.getSlot(), 20_000, "getSlot");
  console.log(ENV_FILE ? `конфиг: ${ENV_FILE}` : "конфиг: .env не найден, дефолты");
  console.log(`провайдер: ${rpc.name} (платный: ${rpc.isPaid}), голова цепи: ${head}\n`);

  const byProgram = new Map<string, number>();
  const pumpDisc = new Map<string, number>();
  let txTotal = 0;
  let failedBlocks = 0;
  let txTracked = 0;
  let decodedCreates = 0;
  let decodedSwaps = 0;
  let decodedTransfers = 0;
  const swapVenues = new Map<string, number>();

  // Берём блоки с отступом от головы: свежайшие ещё могут быть неполными.
  for (let i = 0; i < blocks; i++) {
    const slot = head - 40 - i;
    process.stderr.write(`блок ${slot}... `);
    let txs: BlockTransaction[] | null;
    const started = Date.now();
    try {
      txs = await withTimeout(rpc.getBlock(slot), 25_000, `getBlock ${slot}`);
    } catch (err) {
      console.error(`ошибка за ${((Date.now() - started) / 1000).toFixed(1)}с: ${String(err)}`);
      failedBlocks++;
      if (failedBlocks >= 3) {
        console.error(
          `\nТри блока подряд не прочитаны. Обычная причина — лимит узла делится ` +
            `с работающим индексером: остановите стек (Ctrl+C) и запустите диагностику одну.`,
        );
        break;
      }
      continue;
    }
    failedBlocks = 0;
    if (!txs) {
      process.stderr.write("пропущенный слот\n");
      continue;
    }
    process.stderr.write(`${txs.length} транзакций\n`);
    txTotal += txs.length;

    for (const tx of txs) {
      const programs = new Set(tx.programIds);
      let tracked = false;
      for (const [id, venue] of Object.entries(PROGRAM_TO_VENUE)) {
        if (programs.has(id)) {
          byProgram.set(venue, (byProgram.get(venue) ?? 0) + 1);
          tracked = true;
        }
      }
      if (!tracked) continue;
      txTracked++;

      // Какие инструкции pump.fun реально встречаются
      for (const ix of tx.instructions) {
        if (ix.programId !== PROGRAM_IDS.PUMP_FUN) continue;
        try {
          const key = hex(decodeBase58(ix.data));
          pumpDisc.set(key, (pumpDisc.get(key) ?? 0) + 1);
        } catch { /* не base58 — пропускаем */ }
      }

      const decoded = decodeTransaction(tx);
      decodedCreates += decoded.creates.length;
      decodedSwaps += decoded.swaps.length;
      decodedTransfers += decoded.transfers.length;
      for (const s of decoded.swaps) swapVenues.set(s.venue, (swapVenues.get(s.venue) ?? 0) + 1);
    }
  }

  console.log(`\n=== Транзакции ===`);
  console.log(`всего в блоках:        ${txTotal}`);
  console.log(`с нашими программами:  ${txTracked} (${pct(txTracked, txTotal)})`);

  console.log(`\n=== По площадкам (транзакций) ===`);
  for (const [venue, n] of [...byProgram].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${venue.padEnd(14)} ${n}`);
  }

  console.log(`\n=== Инструкции pump.fun по дискриминаторам ===`);
  if (pumpDisc.size === 0) {
    console.log("  ни одной инструкции pump.fun в выборке");
  }
  for (const [d, n] of [...pumpDisc].sort((a, b) => b[1] - a[1]).slice(0, 12)) {
    const name = KNOWN_DISC.get(d);
    console.log(`  ${d}  ${String(n).padStart(5)}  ${name ?? "НЕИЗВЕСТНАЯ"}`);
  }

  console.log(`\n=== Что распознали декодеры ===`);
  console.log(`  создания токенов: ${decodedCreates}`);
  console.log(`  свопы:            ${decodedSwaps}`);
  for (const [venue, n] of [...swapVenues].sort((a, b) => b[1] - a[1])) {
    console.log(`      ${venue.padEnd(14)} ${n}`);
  }
  console.log(`  трансферы:        ${decodedTransfers}`);

  const createCount = pumpDisc.get(hex(DISC.PUMP_CREATE)) ?? 0;
  if (createCount > decodedCreates) {
    console.log(
      `\nПРОБЛЕМА: инструкций create в блоках ${createCount}, а декодер узнал ${decodedCreates}. ` +
        `Расходится разбор аккаунтов инструкции.`,
    );
  } else if (createCount === 0) {
    console.log(
      `\nВ выборке нет ни одного create. Это нормально для нескольких блоков подряд: ` +
        `запуски идут реже, чем сделки. Прогоните с --blocks=30, чтобы судить.`,
    );
  }
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
