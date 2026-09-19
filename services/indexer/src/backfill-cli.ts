import { decodeTransaction } from "@stt/decoders";
import { createRpcProvider } from "@stt/providers";
import { closePool, markGapFilled, recordGaps, writeDecodedBatch } from "./db-facade.js";

/**
 * Первичная загрузка истории (этап 1 ТЗ: бэкфилл за 3–6 месяцев).
 *
 *   pnpm --filter @stt/indexer backfill -- --from=300000000 --to=300100000
 *
 * На бесплатном RPC это медленно по определению: узел лимитирует запросы.
 * Для первичной загрузки за прошлые месяцы ТЗ предлагает готовый датасет
 * Dune — этот CLI нужен для добора дыр и коротких диапазонов.
 */
async function main(): Promise<void> {
  const arg = (name: string): number | undefined => {
    const v = process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
    return v === undefined ? undefined : Number(v);
  };
  const from = arg("from");
  const to = arg("to");
  const concurrency = arg("concurrency") ?? 4;
  if (from === undefined || to === undefined || from > to) {
    console.error("укажите --from=<slot> --to=<slot>");
    process.exit(1);
  }

  const rpc = createRpcProvider();
  console.log(`бэкфилл ${from}..${to} через ${rpc.name} (платный: ${rpc.isPaid})`);

  let processed = 0;
  let written = 0;
  const queue: number[] = [];
  for (let s = from; s <= to; s++) queue.push(s);
  await recordGaps(queue);

  const worker = async (): Promise<void> => {
    for (;;) {
      const slot = queue.shift();
      if (slot === undefined) return;
      try {
        const txs = await rpc.getBlock(slot);
        if (txs) {
          const decoded = txs.map(decodeTransaction)
            .filter((d) => d.creates.length || d.swaps.length || d.transfers.length);
          if (decoded.length) {
            const stats = await writeDecodedBatch({ txs: decoded });
            written += stats.trades + stats.transfers;
          }
        }
        await markGapFilled(slot);
      } catch (err) {
        console.error(`слот ${slot}: ${String(err)}`);
      }
      if (++processed % 200 === 0) {
        console.log(`  ${processed}/${to - from + 1} слотов, строк: ${written}`);
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, worker));
  console.log(`готово: ${processed} слотов, строк ${written}`);
  await closePool();
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
