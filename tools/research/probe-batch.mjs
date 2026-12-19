#!/usr/bin/env node
/**
 * Диагностика формата ответа RPC.
 *
 * Вкладка «Связи» разбирает переводы по полю parsed у инструкций —
 * оно появляется только при encoding: "jsonParsed". Не каждый провайдер
 * его отдаёт, и внешне это неотличимо от «переводов нет»: транзакции
 * приходят, ошибок нет, находок ноль.
 *
 * Запуск: node tools/research/probe-batch.mjs [ADDRESS]
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const envPath = resolve(ROOT, '.env');
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const ADDRESS = process.argv[2] ?? '9hDr98j32CFQ9t5tToTuy2KF1ipBg7mfd1KumKqjWf4L';
const RPC = process.env.RPC_HTTP_URL || 'https://api.mainnet-beta.solana.com';

async function post(payload) {
  const res = await fetch(RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

const SYSTEM_TYPES = ['transfer', 'transferWithSeed', 'createAccount', 'createAccountWithSeed'];

/** Подробности найденных System-переводов: кто кому и участвует ли сам адрес. */
function details(tx, address) {
  const all = [
    ...(tx?.transaction?.message?.instructions ?? []),
    ...(tx?.meta?.innerInstructions ?? []).flatMap((i) => i.instructions),
  ];
  const out = [];
  for (const ix of all) {
    if (ix.program !== 'system') continue;
    if (!SYSTEM_TYPES.includes(ix.parsed?.type)) continue;
    const info = ix.parsed?.info ?? {};
    const src = info.source ?? info.fromPubkey;
    const dst = info.destination ?? info.newAccount ?? info.toPubkey;
    out.push({
      тип: ix.parsed.type,
      откуда: src,
      куда: dst,
      lamports: info.lamports,
      адрес_участвует: src === address || dst === address,
    });
  }
  return out;
}

/** Как выглядит инструкция: разобранная или сырая. */
function shape(tx) {
  const ixs = tx?.transaction?.message?.instructions ?? [];
  const first = ixs[0] ?? {};
  const parsedCount = ixs.filter((i) => i.parsed !== undefined).length;
  const systemTransfers = [
    ...ixs,
    ...(tx?.meta?.innerInstructions ?? []).flatMap((i) => i.instructions),
  ].filter((i) => i.program === 'system' && ['transfer', 'transferWithSeed', 'createAccount', 'createAccountWithSeed'].includes(i.parsed?.type)).length;

  return {
    есть_meta: Boolean(tx?.meta),
    // Обход отбрасывает транзакцию целиком, если meta.err истинно.
    // У успешной транзакции там должен быть null.
    meta_err: JSON.stringify(tx?.meta?.err ?? null),
    err_истинно: Boolean(tx?.meta?.err),
    blockTime: tx?.blockTime ?? null,
    инструкций: ixs.length,
    с_полем_parsed: parsedCount,
    поля_первой: Object.keys(first).join(', ') || '—',
    system_переводов: systemTransfers,
  };
}

async function main() {
  console.log(`RPC:   ${RPC.replace(/api_key=[^&]*/, 'api_key=***')}`);
  console.log(`Адрес: ${ADDRESS}\n`);

  const sigsRes = await post({
    jsonrpc: '2.0', id: 1, method: 'getSignaturesForAddress', params: [ADDRESS, { limit: 5 }],
  });
  const sigs = (sigsRes.result ?? []).filter((s) => !s.err).map((s) => s.signature);
  if (sigs.length === 0) {
    console.log('Подписей нет — проверять нечего.');
    return;
  }
  console.log(`Подписей взято: ${sigs.length}\n`);

  const params = (sig) => [sig, { maxSupportedTransactionVersion: 0, encoding: 'jsonParsed' }];

  console.log('--- по одной ---');
  for (const sig of sigs.slice(0, 3)) {
    const r = await post({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: params(sig) });
    if (r.error) { console.log(`  ${sig.slice(0, 8)}… ошибка ${r.error.code}: ${r.error.message}`); continue; }
    console.log(`  ${sig.slice(0, 8)}…`, JSON.stringify(shape(r.result)));
    for (const d of details(r.result, ADDRESS)) {
      console.log(`      ${d.тип}: ${String(d.откуда).slice(0, 8)}… -> ${String(d.куда).slice(0, 8)}…`
        + ` ${(Number(d.lamports) / 1e9).toFixed(6)} SOL`
        + ` | адрес участвует: ${d.адрес_участвует ? 'ДА' : 'нет'}`);
    }
  }

  console.log('\n--- пачкой ---');
  const batch = await post(
    sigs.slice(0, 3).map((sig, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'getTransaction', params: params(sig) })),
  );
  if (!Array.isArray(batch)) {
    console.log('  ОТВЕТ НЕ МАССИВ — провайдер не поддерживает батчи:', JSON.stringify(batch).slice(0, 200));
  } else {
    for (const r of batch) {
      if (r.error) { console.log(`  id=${r.id} ошибка ${r.error.code}: ${r.error.message}`); continue; }
      console.log(`  id=${r.id}`, JSON.stringify(shape(r.result)));
    }
  }

  console.log('\n--- Вывод ---');
  console.log('Если «с_полем_parsed: 0» — провайдер игнорирует jsonParsed,');
  console.log('и разбор переводов по инструкциям работать не будет.');
  console.log('Если по одной работает, а пачкой нет — провайдер ломает батчи.');
  console.log('Если везде «адрес участвует: нет» — переводы идут между служебными');
  console.log('аккаунтами, а сам кошелёк стороной сделки не выступает, и фильтр');
  console.log('обхода их справедливо отбрасывает: искать связи надо иначе.');
}

main().catch((e) => { console.error('ОШИБКА:', e.message); process.exit(1); });
