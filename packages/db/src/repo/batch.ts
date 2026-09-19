import type { PoolClient } from "pg";
import type { Pool } from "../index.js";

/**
 * Батчевая идемпотентная вставка (раздел 4 ТЗ).
 * Переобработка одного слота не должна ничего портить, поэтому везде
 * ON CONFLICT DO NOTHING, а не отдельная проверка существования.
 */
export async function insertBatch(
  db: Pool | PoolClient,
  table: string,
  columns: readonly string[],
  rows: readonly (readonly unknown[])[],
  conflict = "DO NOTHING",
  chunkSize = 500,
): Promise<number> {
  if (rows.length === 0) return 0;
  let inserted = 0;
  for (let offset = 0; offset < rows.length; offset += chunkSize) {
    const chunk = rows.slice(offset, offset + chunkSize);
    const params: unknown[] = [];
    const tuples = chunk.map((row) => {
      const placeholders = row.map((value) => {
        params.push(value);
        return `$${params.length}`;
      });
      return `(${placeholders.join(",")})`;
    });
    const sql =
      `INSERT INTO ${table} (${columns.join(",")}) VALUES ${tuples.join(",")} ` +
      `ON CONFLICT ${conflict}`;
    const res = await db.query(sql, params);
    inserted += res.rowCount ?? 0;
  }
  return inserted;
}

/** numeric(40,0) принимает строку — так bigint не теряет точность по дороге. */
export const big = (v: bigint | number): string => v.toString();
