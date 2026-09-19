import { ENV_FILE } from "@stt/config";
import { PROGRAM_IDS, PROGRAM_TO_VENUE, SYSTEM_ADDRESSES } from "@stt/core";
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
  [hex(DISC.PUMP_CREATE), "create (старая)"],
  [hex(DISC.PUMP_CREATE_V2), "create_v2"],
  [hex(DISC.PUMP_EXTEND_ACCOUNT), "extend_account (служебная)"],
  [hex(DISC.PUMP_BUY), "buy"],
  [hex(DISC.PUMP_SELL), "sell"],
  [hex(DISC.PUMP_MIGRATE), "migrate"],
  // Не инструкции: обёртка, которой Anchor пишет события через self-CPI,
  // и служебная бухгалтерия pump.fun. Мешают читать список, если их не
  // подписать.
  ["e445a52e51cb9a1d", "anchor event (self-CPI, не инструкция)"],
  ["f945a4da9667548a", "close_user_volume_accumulator (служебная)"],
  ["1416567bc61cdb84", "collect_creator_fee (служебная)"],
]);

/**
 * SPL Token: создание минта. Это структурный признак рождения токена,
 * не зависящий от того, как называется инструкция в программе-лончпаде
 * и менялся ли её дискриминатор. Если такие транзакции есть, а декодер
 * создания не видит — виноват декодер, а не редкость запусков.
 */
const SPL_INITIALIZE_MINT = 0;
const SPL_INITIALIZE_MINT2 = 20;

function createsMintAccount(tx: BlockTransaction): boolean {
  for (const ix of tx.instructions) {
    if (ix.programId !== SYSTEM_ADDRESSES.TOKEN_PROGRAM && ix.programId !== SYSTEM_ADDRESSES.TOKEN_2022) {
      continue;
    }
    try {
      const tag = decodeBase58(ix.data)[0];
      if (tag === SPL_INITIALIZE_MINT || tag === SPL_INITIALIZE_MINT2) return true;
    } catch { /* не base58 */ }
  }
  return false;
}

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
  let readBlocks = 0;
  let txTracked = 0;
  let decodedCreates = 0;
  let realMintCreations = 0;
  let mintCreationsWithPump = 0;
  let pumpSwapInstructions = 0;
  let decodedSwaps = 0;
  let decodedTransfers = 0;
  const swapVenues = new Map<string, number>();

  // Блоки качаются параллельно: каждый — мегабайт-другой JSON, и
  // последовательная загрузка упирается не в лимит запросов, а в сеть.
  // Общий темп всё равно держит RateLimiter внутри провайдера.
  const concurrency = Number(process.argv.find((a) => a.startsWith("--concurrency="))?.split("=")[1] ?? 5);
  const slots = Array.from({ length: blocks }, (_, i) => head - 40 - i);
  const started = Date.now();
  let done = 0;

  const fetchBlock = async (slot: number): Promise<BlockTransaction[] | null> => {
    try {
      const txs = await withTimeout(rpc.getBlock(slot), 25_000, `getBlock ${slot}`);
      failedBlocks = 0;
      return txs;
    } catch (err) {
      failedBlocks++;
      process.stderr.write(`блок ${slot}: ${String(err)}\n`);
      return null;
    } finally {
      done++;
      const rate = done / Math.max(1, (Date.now() - started) / 1000);
      process.stderr.write(
        `\r${done}/${blocks} блоков, ${rate.toFixed(1)}/с, осталось ~${Math.max(0, Math.round((blocks - done) / Math.max(rate, 0.01)))}с   `,
      );
    }
  };

  for (let offset = 0; offset < slots.length; offset += concurrency) {
    const group = slots.slice(offset, offset + concurrency);
    const results = await Promise.all(group.map(fetchBlock));

    if (failedBlocks >= 3) {
      process.stderr.write("\n");
      console.error(
        `Три блока подряд не прочитаны. Обычная причина — лимит узла делится ` +
          `с работающим индексером: остановите стек (Ctrl+C) и запустите диагностику одну.`,
      );
      break;
    }

    for (const txs of results) {
      if (!txs) continue;
      readBlocks++;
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

        for (const ix of tx.instructions) {
          if (ix.programId !== PROGRAM_IDS.PUMP_FUN) continue;
          try {
            const data = decodeBase58(ix.data);
            const key = hex(data);
            pumpDisc.set(key, (pumpDisc.get(key) ?? 0) + 1);
            if (key === hex(DISC.PUMP_BUY) || key === hex(DISC.PUMP_SELL)) pumpSwapInstructions++;
          } catch { /* не base58 — пропускаем */ }
        }

        if (createsMintAccount(tx)) {
          realMintCreations++;
          if (programs.has(PROGRAM_IDS.PUMP_FUN)) mintCreationsWithPump++;
        }

        const decoded = decodeTransaction(tx);
        decodedCreates += decoded.creates.length;
        decodedSwaps += decoded.swaps.length;
        decodedTransfers += decoded.transfers.length;
        for (const sw of decoded.swaps) swapVenues.set(sw.venue, (swapVenues.get(sw.venue) ?? 0) + 1);
      }
    }
  }
  process.stderr.write("\n");

  console.log(`\n=== Транзакции ===`);
  console.log(`блоков прочитано:      ${readBlocks} из ${blocks}`);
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

  console.log(`\n=== Создание токенов: факт против декодера ===`);
  console.log(`  транзакций с InitializeMint:        ${realMintCreations}`);
  console.log(`  из них с участием pump.fun:        ${mintCreationsWithPump}`);
  const byDisc = (pumpDisc.get(hex(DISC.PUMP_CREATE)) ?? 0) + (pumpDisc.get(hex(DISC.PUMP_CREATE_V2)) ?? 0);
  console.log(`  инструкций create/create_v2:        ${byDisc}`);
  console.log(`  распознано декодером:              ${decodedCreates}`);

  // Выводы имеют смысл только на полноценной выборке. Если половина
  // блоков не прочитана, ноль созданий означает «данных нет», а не
  // «декодер не работает» — и сказать это надо прямо, иначе вывод
  // уведёт в ложном направлении.
  const sampleIsThin = readBlocks < blocks / 2;

  if (sampleIsThin) {
    console.log(
      `\nВЫБОРКА НЕПОЛНАЯ: прочитано ${readBlocks} блоков из ${blocks}. ` +
        `Выводы по ней делать нельзя.\n` +
        `Почти всегда это конкуренция за лимит узла с работающим индексером: ` +
        `остановите стек (Ctrl+C в окне pnpm start) и повторите.`,
    );
  } else if (mintCreationsWithPump > decodedCreates) {
    console.log(
      `\nПРОБЛЕМА: pump.fun создал ${mintCreationsWithPump} токенов, декодер узнал ${decodedCreates}. ` +
        `Инструкция создания изменилась или разошёлся разбор её аккаунтов.`,
    );
  } else if (realMintCreations === 0) {
    const seconds = Math.round(readBlocks * 0.4);
    console.log(
      `\nВ выборке нет создания минтов ни одним лончпадом. ${readBlocks} блоков — ` +
        `это около ${seconds} секунд цепи; чтобы судить уверенно, нужно хотя бы 60 блоков.`,
    );
  } else {
    console.log(`\nСоздания токенов распознаются корректно.`);
  }

  console.log(`\n=== Свопы pump.fun: инструкции против декодера ===`);
  console.log(`  инструкций buy/sell:    ${pumpSwapInstructions}`);
  console.log(`  распознано свопов:      ${swapVenues.get("pumpfun") ?? 0}`);
  if (pumpSwapInstructions > (swapVenues.get("pumpfun") ?? 0) * 2) {
    console.log(
      `  Распознаётся меньше половины. Обычная причина — своп внутри чужой ` +
        `транзакции, где подписант не совпадает с торгующим аккаунтом.`,
    );
  }
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
