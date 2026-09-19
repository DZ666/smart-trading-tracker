import type { PoolClient } from "pg";
import type { DecodedCreate, DecodedSwap, DecodedTransfer, DecodedTx } from "@stt/decoders";
import { getPool, type Pool } from "../index.js";
import { big, insertBatch } from "./batch.js";

export interface IndexedBatch {
  txs: readonly DecodedTx[];
}

export interface WriteStats {
  tokens: number;
  trades: number;
  transfers: number;
  wallets: number;
}

export async function writeDecodedBatch(
  batch: IndexedBatch,
  db: Pool | PoolClient = getPool(),
): Promise<WriteStats> {
  const tokens: unknown[][] = [];
  const trades: unknown[][] = [];
  const transfers: unknown[][] = [];
  const wallets = new Map<string, unknown[]>();

  const seeWallet = (address: string, slot: number, fundedBy?: string, fundedAt?: Date | null): void => {
    const existing = wallets.get(address);
    if (existing && !fundedBy) return;
    wallets.set(address, [address, slot, fundedBy ?? existing?.[2] ?? null, fundedAt ?? existing?.[3] ?? null]);
  };

  for (const tx of batch.txs) {
    const blockTime = tx.blockTime ?? new Date(0);

    for (const c of tx.creates as DecodedCreate[]) {
      tokens.push([c.mint, tx.slot, blockTime, c.creator, c.launchpad, c.symbol || null, c.name || null]);
      seeWallet(c.creator, tx.slot);
    }

    for (const s of tx.swaps as DecodedSwap[]) {
      trades.push([
        tx.signature, s.ixIndex, s.mint, s.wallet, s.side,
        big(s.solLamports), big(s.tokenAmount), big(s.priceSol),
        tx.slot, blockTime, s.venue,
        big(tx.priorityFeeLamports), big(tx.jitoTipLamports),
      ]);
      seeWallet(s.wallet, tx.slot);
    }

    for (const t of tx.transfers as DecodedTransfer[]) {
      transfers.push([tx.signature, t.ixIndex, t.src, t.dst, t.mint, big(t.amount), tx.slot, blockTime]);
      seeWallet(t.src, tx.slot);
      // Раздел 5 ТЗ: ребро funding — первый входящий SOL-трансфер на кошелёк.
      // Первым выигрывает ON CONFLICT DO NOTHING, поэтому порядок обхода
      // по возрастанию слота даёт именно первого фандера.
      if (t.mint === "native") seeWallet(t.dst, tx.slot, t.src, blockTime);
      else seeWallet(t.dst, tx.slot);
    }
  }

  const [tokenCount, tradeCount, transferCount, walletCount] = [
    await insertBatch(db, "token",
      ["mint", "created_slot", "created_at", "creator", "launchpad", "symbol", "name"],
      tokens, "(mint) DO NOTHING"),
    await insertBatch(db, "trade",
      ["signature", "ix_index", "mint", "wallet", "side", "sol_amount", "token_amount",
       "price_sol", "slot", "block_time", "venue", "priority_fee", "jito_tip"],
      trades, "(signature, ix_index, block_time) DO NOTHING"),
    await insertBatch(db, "transfer",
      ["signature", "ix_index", "src", "dst", "mint", "amount", "slot", "block_time"],
      transfers, "(signature, ix_index) DO NOTHING"),
    await insertBatch(db, "wallet",
      ["address", "first_seen_slot", "funded_by", "funded_at"],
      [...wallets.values()],
      `(address) DO UPDATE SET
         funded_by = COALESCE(wallet.funded_by, EXCLUDED.funded_by),
         funded_at = COALESCE(wallet.funded_at, EXCLUDED.funded_at),
         first_seen_slot = LEAST(wallet.first_seen_slot, EXCLUDED.first_seen_slot)`),
  ];

  return { tokens: tokenCount, trades: tradeCount, transfers: transferCount, wallets: walletCount };
}

/** Миграция токена: первая сделка вне launchpad-а, на котором он создан. */
export async function markMigrated(mint: string, at: Date, to: string, db: Pool = getPool()): Promise<void> {
  await db.query(
    `UPDATE token SET migrated_at = COALESCE(migrated_at, $2), migrated_to = COALESCE(migrated_to, $3)
       WHERE mint = $1`,
    [mint, at, to],
  );
}

// ------------------------------------------------------------------ курсор

export async function getCursor(name: string, db: Pool = getPool()): Promise<number | null> {
  const { rows } = await db.query<{ last_slot: bigint }>(
    "SELECT last_slot FROM indexer_cursor WHERE name = $1", [name]);
  return rows[0] ? Number(rows[0].last_slot) : null;
}

export async function setCursor(name: string, slot: number, db: Pool = getPool()): Promise<void> {
  await db.query(
    `INSERT INTO indexer_cursor (name, last_slot) VALUES ($1, $2)
       ON CONFLICT (name) DO UPDATE SET last_slot = GREATEST(indexer_cursor.last_slot, EXCLUDED.last_slot),
                                        updated_at = now()`,
    [name, slot],
  );
}

// ------------------------------------------------- детектор разрывов слотов

export async function recordGaps(slots: readonly number[], db: Pool = getPool()): Promise<number> {
  return insertBatch(db, "slot_gap", ["slot"], slots.map((s) => [s]), "(slot) DO NOTHING");
}

export async function takeGaps(limit: number, db: Pool = getPool()): Promise<number[]> {
  const { rows } = await db.query<{ slot: bigint }>(
    `UPDATE slot_gap SET attempts = attempts + 1
       WHERE slot IN (SELECT slot FROM slot_gap WHERE filled_at IS NULL AND attempts < 5
                       ORDER BY slot LIMIT $1 FOR UPDATE SKIP LOCKED)
     RETURNING slot`,
    [limit],
  );
  return rows.map((r) => Number(r.slot));
}

export async function markGapFilled(slot: number, db: Pool = getPool()): Promise<void> {
  await db.query("UPDATE slot_gap SET filled_at = now() WHERE slot = $1", [slot]);
}

export async function pendingGapCount(db: Pool = getPool()): Promise<number> {
  const { rows } = await db.query<{ n: string }>(
    "SELECT COUNT(*)::text AS n FROM slot_gap WHERE filled_at IS NULL");
  return Number(rows[0]?.n ?? 0);
}
