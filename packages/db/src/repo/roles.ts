import { getPool, type Pool } from "../index.js";

/**
 * Раздел 4 ТЗ: разметка ролей внутри токена.
 * Воркер срабатывает через N слотов после создания токена, когда бандл
 * уже отработал, но до того, как в токен набежала органика.
 *
 * Считаем в SQL целиком: перекладывать миллионы сделок в Node ради
 * сравнения слотов — бессмысленная трата памяти.
 */
export async function computeRolesForToken(
  mint: string,
  thresholds: { bundlerMaxSlotDelta: number; sniperMaxSlotDelta: number },
  db: Pool = getPool(),
): Promise<number> {
  const { rowCount } = await db.query(
    `
    WITH t AS (SELECT mint, created_slot, creator FROM token WHERE mint = $1),
    first_buy AS (
      SELECT tr.wallet,
             MIN(tr.slot) AS entry_slot,
             SUM(tr.token_amount) FILTER (WHERE tr.side = 'buy') AS bought
      FROM trade tr JOIN t ON t.mint = tr.mint
      WHERE tr.side = 'buy'
      GROUP BY tr.wallet
    ),
    total AS (SELECT NULLIF(SUM(bought), 0) AS total_bought FROM first_buy)
    INSERT INTO token_role (mint, wallet, role, entry_slot, supply_pct)
    SELECT
      t.mint,
      f.wallet,
      CASE
        WHEN f.wallet = t.creator THEN 'dev'
        WHEN f.entry_slot - t.created_slot <= $2 THEN 'bundler'
        WHEN f.entry_slot - t.created_slot <= $3 THEN 'sniper'
        ELSE 'organic'
      END,
      f.entry_slot,
      COALESCE(f.bought / total.total_bought, 0)
    FROM first_buy f CROSS JOIN t CROSS JOIN total
    ON CONFLICT (mint, wallet) DO UPDATE
      SET role = EXCLUDED.role, entry_slot = EXCLUDED.entry_slot, supply_pct = EXCLUDED.supply_pct
    `,
    [mint, thresholds.bundlerMaxSlotDelta, thresholds.sniperMaxSlotDelta],
  );

  // Отмечаем факт расчёта независимо от того, нашлось ли что размечать.
  // Иначе токен без сделок в индексе будет выбираться воркером вечно.
  await db.query("UPDATE token SET roles_computed_at = now() WHERE mint = $1", [mint]);
  return rowCount ?? 0;
}

/**
 * Токены, которым пора считать роли: создан N слотов назад, роли ещё не
 * считали, и по нему уже есть хотя бы одна сделка. Последнее условие
 * важное: без сделок размечать нечего, а «пустой» токен без отметки
 * возвращался бы в выборку бесконечно.
 */
export async function tokensAwaitingRoles(
  minSlotAge: number,
  limit: number,
  db: Pool = getPool(),
): Promise<{ mint: string; createdSlot: number }[]> {
  const { rows } = await db.query<{ mint: string; created_slot: bigint }>(
    `SELECT t.mint, t.created_slot
       FROM token t
      WHERE t.roles_computed_at IS NULL
        AND t.created_slot + $1 <= (SELECT COALESCE(MAX(last_slot), 0) FROM indexer_cursor)
        AND EXISTS (SELECT 1 FROM trade tr WHERE tr.mint = t.mint)
      ORDER BY t.created_slot
      LIMIT $2`,
    [minSlotAge, limit],
  );
  return rows.map((r) => ({ mint: r.mint, createdSlot: Number(r.created_slot) }));
}

/**
 * Раздел 4 ТЗ: supply_pct — доля supply у кластера бандлеров на момент миграции.
 * Главный фильтр качества токена: забрали слишком много — выйти невозможно.
 */
export async function bundleSupplyPct(mint: string, db: Pool = getPool()): Promise<number> {
  const { rows } = await db.query<{ pct: string | null }>(
    `SELECT COALESCE(SUM(supply_pct), 0)::text AS pct
       FROM token_role WHERE mint = $1 AND role IN ('dev','bundler')`,
    [mint],
  );
  return Number(rows[0]?.pct ?? 0);
}
