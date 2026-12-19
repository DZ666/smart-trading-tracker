import { query } from "@/lib/db";
import { extractTransfers } from "./extract";
import { fetchLamports, getTransactions, signaturesFor } from "./rpc";

/**
 * Проверка наблюдаемых адресов на движение денег.
 *
 * Смысл вотчлиста не в том, чтобы видеть остаток, а в том, чтобы
 * поймать момент, когда с оборотного кошелька уходят деньги: обычно
 * следом появляется свежий пустой адрес и минт. Это единственный
 * сигнал, который приходит ДО того, как токен существует, — по самому
 * токену ловить уже поздно.
 *
 * Поэтому сравниваем не с нулём, а с базой: остаток на момент
 * постановки на наблюдение. Падение остатка или новый исходящий
 * перевод после checked_at взводит moved.
 */

export interface WatchCheck {
  address: string;
  moved: boolean;
  balance: bigint;
  outTo: string | null;
  outLamports: bigint;
  outAt: Date | null;
  /** Что помешало разобрать историю, если помешало. */
  problem: string | null;
}

/** Сколько последних подписей смотреть на адрес — исходящее свежее этого уже неинтересно. */
const SIG_LIMIT = 40;

/**
 * Потолок на адрес. RPC может тормозить или отстаиваться после 429, и
 * тогда проверка висит без признаков жизни. Лучше вернуть остаток без
 * разбора истории и сказать об этом, чем не вернуть ничего.
 */
const PER_ADDRESS_MS = 25_000;

const withTimeout = async <T>(p: Promise<T>, ms: number, fallback: T): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const guard = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  try {
    return await Promise.race([p, guard]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

export async function checkWatched(addresses: string[]): Promise<WatchCheck[]> {
  if (addresses.length === 0) return [];

  const rows = await query<{
    address: string; base_lamports: string | null; checked_at: Date | null;
  }>(
    `SELECT address, base_lamports::text, checked_at
       FROM link_watch WHERE address = ANY($1::text[])`,
    [addresses],
  );
  const state = new Map(rows.map((r) => [r.address, r]));

  const balances = await fetchLamports(addresses);
  const out: WatchCheck[] = [];

  for (const [address, lamports] of balances) {
    const b = { address, lamports };
    const prev = state.get(b.address);
    const base = prev?.base_lamports === null || prev?.base_lamports === undefined
      ? null
      : BigInt(prev.base_lamports);
    const since = prev?.checked_at ?? null;

    // Один проблемный адрес не должен ронять всю проверку: остаток у
    // нас уже есть, и его одного хватает, чтобы заметить уход денег.
    let problem: string | null = null;
    const last = await withTimeout(
      lastOutgoing(b.address, since).catch((e: unknown) => {
        problem = String(e);
        return null;
      }),
      PER_ADDRESS_MS,
      null,
    );
    if (last === null && problem === null && since === null) {
      problem = "история не успела разобраться за 25 с — показан только остаток";
    }

    // Остаток может просесть и на комиссиях, поэтому порог — 0.05 SOL:
    // ниже этого движение не отличить от платы за транзакции.
    const drained = base !== null && base - b.lamports > 50_000_000n;
    const moved = drained || last !== null;

    out.push({
      address: b.address,
      moved,
      balance: b.lamports,
      outTo: last?.dst ?? null,
      outLamports: last?.amount ?? 0n,
      outAt: last?.at ?? null,
      problem,
    });
  }

  await persist(out);
  return out;
}

/** Последний исходящий перевод с адреса позже указанного момента. */
async function lastOutgoing(
  address: string,
  since: Date | null,
): Promise<{ dst: string; amount: bigint; at: Date } | null> {
  const sigs = await signaturesFor(address, { limit: SIG_LIMIT });
  const fresh = sigs
    .filter((s) => (since === null ? true : (s.blockTime ?? 0) * 1000 > since.getTime()))
    .slice(0, SIG_LIMIT);
  if (fresh.length === 0) return null;

  const txs = await getTransactions(fresh.map((s) => s.signature));
  let best: { dst: string; amount: bigint; at: Date } | null = null;

  for (let i = 0; i < txs.length; i++) {
    const tx = txs[i];
    const sig = fresh[i]?.signature;
    if (!tx || sig === undefined) continue;
    for (const t of extractTransfers(sig, tx)) {
      if (t.src !== address) continue;
      // Интересен самый крупный исходящий, а не самый свежий: мелочь
      // на комиссии и аренду ATA уходит постоянно и сигналом не является.
      if (best === null || t.amount > best.amount) {
        best = { dst: t.dst, amount: t.amount, at: t.blockTime };
      }
    }
  }
  return best;
}

async function persist(checks: readonly WatchCheck[]): Promise<void> {
  for (const c of checks) {
    await query(
      `UPDATE link_watch
          SET balance_lamports  = $2,
              base_lamports     = COALESCE(base_lamports, $2),
              moved             = moved OR $3,
              last_out_to       = COALESCE($4, last_out_to),
              last_out_lamports = COALESCE($5, last_out_lamports),
              last_out_at       = COALESCE($6, last_out_at),
              checked_at        = now()
        WHERE address = $1`,
      [
        c.address,
        c.balance.toString(),
        c.moved,
        c.outTo,
        c.outLamports > 0n ? c.outLamports.toString() : null,
        c.outAt,
      ],
    );
  }
}

/** Снять флаг после того, как сигнал отработан. */
export const acknowledgeWatch = (address: string): Promise<unknown> =>
  query(
    `UPDATE link_watch
        SET moved = false, base_lamports = balance_lamports
      WHERE address = $1`,
    [address],
  );
