#!/usr/bin/env node
/**
 * Пробник: приходят ли переводы SOL через getSignaturesForAddress.
 * Запуск:  node tools/research/probe-address.mjs [ADDRESS] [LIMIT]
 * RPC берётся из RPC_HTTP_URL (.env в корне репо) или дефолтного публичного узла.
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');

// --- .env (минимальный парсер, без зависимостей) ---
const envPath = resolve(ROOT, '.env');
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}

const ADDRESS = process.argv[2] ?? '9hDr98j32CFQ9t5tToTuy2KF1ipBg7mfd1KumKqjWf4L';
const LIMIT = Number(process.argv[3] ?? 50);
const RPC = process.env.RPC_HTTP_URL || 'https://api.mainnet-beta.solana.com';
const RPS = Number(process.env.RPC_MAX_RPS || 2);
const GAP_MS = Math.ceil(1000 / Math.max(RPS, 1));

const SYSTEM_PROGRAM = '11111111111111111111111111111111';
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const WSOL = 'So11111111111111111111111111111111111111112';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let rpcCalls = 0;
async function rpc(method, params, attempt = 0) {
  rpcCalls++;
  let res;
  try {
    res = await fetch(RPC, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: rpcCalls, method, params })
    });
  } catch (e) {
    if (attempt < 3) { await sleep(1000 * (attempt + 1)); return rpc(method, params, attempt + 1); }
    throw new Error(`сеть недоступна: ${e.message}`);
  }
  if (res.status === 429) {
    if (attempt >= 5) throw Object.assign(new Error('RATE_LIMIT'), { code: 429 });
    const wait = 1000 * 2 ** attempt;
    console.error(`  429, жду ${wait}ms...`);
    await sleep(wait);
    return rpc(method, params, attempt + 1);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const json = await res.json();
  if (json.error) {
    if (json.error.code === 429 || /rate/i.test(json.error.message ?? '')) {
      if (attempt >= 5) throw Object.assign(new Error('RATE_LIMIT'), { code: 429 });
      await sleep(1000 * 2 ** attempt);
      return rpc(method, params, attempt + 1);
    }
    throw new Error(`RPC error ${json.error.code}: ${json.error.message}`);
  }
  await sleep(GAP_MS);
  return json.result;
}

/** Классифицирует транзакцию по набору задействованных программ. */
function classify(tx, address) {
  const msg = tx.transaction.message;
  const keys = (msg.accountKeys ?? []).map((k) => (typeof k === 'string' ? k : k.pubkey));
  const loaded = tx.meta?.loadedAddresses;
  const allKeys = [...keys, ...(loaded?.writable ?? []), ...(loaded?.readonly ?? [])];

  const programs = new Set();
  const ixs = msg.instructions ?? [];
  for (const ix of ixs) {
    const pid = ix.programId ?? allKeys[ix.programIdIndex];
    if (pid) programs.add(pid);
  }
  for (const inner of tx.meta?.innerInstructions ?? []) {
    for (const ix of inner.instructions) {
      const pid = ix.programId ?? allKeys[ix.programIdIndex];
      if (pid) programs.add(pid);
    }
  }

  const idx = allKeys.indexOf(address);
  let solDelta = null;
  if (idx >= 0 && tx.meta?.preBalances && tx.meta?.postBalances) {
    solDelta = (tx.meta.postBalances[idx] - tx.meta.preBalances[idx]) / 1e9;
  }

  const hasSystem = programs.has(SYSTEM_PROGRAM);
  const hasToken = programs.has(TOKEN_PROGRAM) || programs.has(TOKEN_2022);
  const hasAta = programs.has(ATA_PROGRAM);
  const other = [...programs].filter(
    (p) => ![SYSTEM_PROGRAM, TOKEN_PROGRAM, TOKEN_2022, ATA_PROGRAM].includes(p)
  );

  const touchesWsol = (tx.meta?.preTokenBalances ?? []).concat(tx.meta?.postTokenBalances ?? [])
    .some((b) => b.mint === WSOL);

  let kind;
  if (hasSystem && other.length === 0 && !hasToken) kind = 'sol_transfer';
  else if (hasSystem && hasAta && other.length === 0) kind = 'account_create';
  else if (other.length > 0) kind = 'program_call';
  else if (hasToken) kind = 'token_transfer';
  else kind = 'other';

  return { kind, programs: [...programs], other, solDelta, touchesWsol };
}

async function main() {
  console.log(`RPC:     ${RPC}`);
  console.log(`Адрес:   ${ADDRESS}`);
  console.log(`Лимит:   ${LIMIT} подписей\n`);

  let sigs;
  try {
    sigs = await rpc('getSignaturesForAddress', [ADDRESS, { limit: LIMIT }]);
  } catch (e) {
    if (e.code === 429) {
      console.log('ИСХОД 3: 429 — публичный RPC не тянет даже getSignaturesForAddress.');
      console.log('Нужен платный узел (Helius/Triton) до того, как строить обход.');
      process.exit(2);
    }
    throw e;
  }

  if (!sigs || sigs.length === 0) {
    console.log('ИСХОД 3: getSignaturesForAddress вернул пусто.');
    console.log('Либо адрес не тот, либо RPC обрезает историю (публичные узлы часто хранят ~2 суток).');
    process.exit(2);
  }

  console.log(`Получено подписей: ${sigs.length}`);
  console.log(`Диапазон: ${new Date((sigs.at(-1).blockTime ?? 0) * 1000).toISOString()} .. ${new Date((sigs[0].blockTime ?? 0) * 1000).toISOString()}\n`);

  const counts = {};
  const samples = { sol_transfer: [], account_create: [], program_call: [], token_transfer: [], other: [] };
  let failed = 0;
  let wsolCount = 0;

  for (let i = 0; i < sigs.length; i++) {
    const s = sigs[i];
    process.stderr.write(`\r  разбор ${i + 1}/${sigs.length}...`);
    let tx;
    try {
      tx = await rpc('getTransaction', [
        s.signature,
        { maxSupportedTransactionVersion: 0, encoding: 'jsonParsed' }
      ]);
    } catch (e) {
      if (e.code === 429) {
        console.error(`\n429 на ${i + 1}-й транзакции — дальше не идём.`);
        break;
      }
      failed++;
      continue;
    }
    if (!tx) { failed++; continue; }

    const c = classify(tx, ADDRESS);
    counts[c.kind] = (counts[c.kind] ?? 0) + 1;
    if (c.touchesWsol) wsolCount++;
    if (samples[c.kind].length < 3) {
      samples[c.kind].push({
        sig: s.signature,
        time: new Date((s.blockTime ?? 0) * 1000).toISOString(),
        solDelta: c.solDelta,
        other: c.other
      });
    }
  }
  process.stderr.write('\r' + ' '.repeat(40) + '\r');

  console.log('--- Разбивка по типу ---');
  for (const [k, v] of Object.entries(counts).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${k.padEnd(16)} ${v}`);
  }
  if (failed) console.log(`  (не удалось получить: ${failed})`);
  console.log(`  транзакций с WSOL: ${wsolCount}`);
  console.log(`  RPC-вызовов сделано: ${rpcCalls}\n`);

  console.log('--- Примеры ---');
  for (const [k, arr] of Object.entries(samples)) {
    if (!arr.length) continue;
    console.log(`  ${k}:`);
    for (const s of arr) {
      const d = s.solDelta === null ? '?' : (s.solDelta > 0 ? '+' : '') + s.solDelta.toFixed(6);
      console.log(`    ${d.padStart(14)} SOL  ${s.time}  https://solscan.io/tx/${s.sig}`);
      if (s.other.length) console.log(`        программы: ${s.other.join(', ')}`);
    }
  }

  console.log('\n--- Вывод ---');
  const solT = counts.sol_transfer ?? 0;
  const create = counts.account_create ?? 0;
  if (solT > 0) {
    console.log(`ИСХОД 1: чистые переводы SOL видны (${solT} шт.).`);
    console.log('Гипотеза про фильтр подписки подтверждена: адресный обход даст рёбра funding.');
  } else if (create > 0 || wsolCount > 0) {
    console.log('ИСХОД 2: чистых переводов SOL нет, но есть создание аккаунта / WSOL.');
    console.log('Финансирование идёт иначе — логику обхода надо пересмотреть до написания вкладки.');
  } else {
    console.log('ИСХОД 2: одни свопы, входящего финансирования в выборке нет.');
    console.log(`Увеличь лимит (node probe-address.mjs ${ADDRESS} 200) — самые ранние транзакции в хвосте истории.`);
  }
}

main().catch((e) => { console.error('\nОШИБКА:', e.message); process.exit(1); });
