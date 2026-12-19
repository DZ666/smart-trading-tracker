#!/usr/bin/env node
/**
 * Сколько подписей провайдер реально отдаёт на один запрос.
 *
 * Обход берёт историю через getSignaturesForAddress с limit=300 и
 * останавливает пагинацию, когда страница пришла короче запрошенной.
 * Если провайдер молча отдаёт меньше, обход считает, что история
 * кончилась, и завершается на первом же запросе.
 *
 * Запуск: node tools/research/probe-sigs.mjs [ADDRESS]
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

const post = async (payload) => {
  const res = await fetch(RPC, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
};

const when = (t) => (t ? new Date(t * 1000).toISOString().slice(0, 19).replace('T', ' ') : '—');

async function page(limit, before) {
  const params = [ADDRESS, before ? { limit, before } : { limit }];
  const r = await post({ jsonrpc: '2.0', id: 1, method: 'getSignaturesForAddress', params });
  if (r.error) throw new Error(`RPC error ${r.error.code}: ${r.error.message}`);
  return r.result ?? [];
}

async function main() {
  console.log(`RPC:   ${RPC.replace(/api_key=[^&]*/, 'api_key=***')}`);
  console.log(`Адрес: ${ADDRESS}\n`);

  for (const limit of [5, 50, 300, 1000]) {
    const got = await page(limit);
    const bad = got.filter((s) => s.err).length;
    console.log(
      `запрошено ${String(limit).padStart(4)} -> пришло ${String(got.length).padStart(4)}` +
      ` | с ошибкой ${bad}` +
      ` | ${when(got.at(-1)?.blockTime)} .. ${when(got[0]?.blockTime)}`,
    );
  }

  console.log('\n--- пагинация по 300 ---');
  let before;
  let total = 0;
  for (let p = 1; p <= 5; p++) {
    const got = await page(300, before);
    total += got.length;
    console.log(`  страница ${p}: ${got.length} (всего ${total}), до ${when(got.at(-1)?.blockTime)}`);
    if (got.length === 0) { console.log('  пустая страница — история кончилась'); break; }
    const next = got.at(-1).signature;
    if (next === before) { console.log('  курсор не сдвинулся — провайдер повторяет страницу'); break; }
    before = next;
  }

  console.log('\n--- Вывод ---');
  console.log('Если на limit=300 приходит заметно меньше 300, но пагинация');
  console.log('продолжает давать новые страницы — провайдер режет размер страницы,');
  console.log('а условие остановки обхода по короткой странице неверно.');
}

main().catch((e) => { console.error('ОШИБКА:', e.message); process.exit(1); });
