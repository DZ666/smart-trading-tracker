import type { PoolClient } from "pg";
import type { Pool } from "../index.js";

/**
 * Батчевая идемпотентная вставка (раздел 4 ТЗ).
 * Переобработка одного слота не должна ничего портить, поэтому везде
 * ON CONFLICT DO NOTHING, а не отдельная проверка существования.
 */

/** Колонки из ON CONFLICT (...) — по ним и берутся блокировки. */
function conflictColumns(conflict: string): string[] {
  const match = /^\s*\(([^)]*)\)/.exec(conflict);
  if (!match) return [];
  return match[1]!.split(",").map((c) => c.trim()).filter(Boolean);
}

function compare(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return -1;
  if (b === null || b === undefined) return 1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
  const as = String(a);
  const bs = String(b);
  return as < bs ? -1 : as > bs ? 1 : 0;
}

/**
 * Упорядочивает строки по ключу конфликта.
 *
 * Без этого два параллельных писателя — живой приём и бэкфилл — берут
 * блокировки на одни и те же строки в разном порядке, и Postgres рвёт
 * одну из транзакций с deadlock detected. Единый порядок ключей у всех
 * писателей убирает саму возможность взаимной блокировки; это дешевле
 * и надёжнее, чем ловить дедлок повторами.
 *
 * Если цель конфликта не указана, сортируем по строке целиком: порядок
 * всё равно будет одинаковым у всех, а это единственное, что нужно.
 */
function ordered(
  columns: readonly string[],
  rows: readonly (readonly unknown[])[],
  conflict: string,
): readonly (readonly unknown[])[] {
  const keys = conflictColumns(conflict)
    .map((c) => columns.indexOf(c))
    .filter((i) => i >= 0);
  const indexes = keys.length > 0 ? keys : columns.map((_, i) => i);

  return [...rows].sort((left, right) => {
    for (const i of indexes) {
      const diff = compare(left[i], right[i]);
      if (diff !== 0) return diff;
    }
    return 0;
  });
}

export async function insertBatch(
  db: Pool | PoolClient,
  table: string,
  columns: readonly string[],
  rows: readonly (readonly unknown[])[],
  conflict = "DO NOTHING",
  chunkSize = 500,
): Promise<number> {
  if (rows.length === 0) return 0;
  const sorted = ordered(columns, rows, conflict);

  let inserted = 0;
  for (let offset = 0; offset < sorted.length; offset += chunkSize) {
    const chunk = sorted.slice(offset, offset + chunkSize);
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
