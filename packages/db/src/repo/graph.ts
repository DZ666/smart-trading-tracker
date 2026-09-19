import type { EdgeType } from "@stt/core";
import { getPool, type Pool } from "../index.js";
import { insertBatch } from "./batch.js";

export interface EdgeRow { src: string; dst: string; type: EdgeType; weight: number; evidenceCount: number }

/**
 * Схлопывает повторы по ключу (src, dst, type): берём максимальный вес и
 * суммируем доказательства. Нужно потому, что ON CONFLICT DO UPDATE не
 * может тронуть одну строку дважды в одной команде, а рёбра приходят из
 * четырёх независимых построителей — рассчитывать, что каждый из них
 * вернёт уникальные пары, значит ждать падения джоба при первой же
 * нестандартной выборке.
 */
export function dedupeEdges(edges: readonly EdgeRow[]): EdgeRow[] {
  const byKey = new Map<string, EdgeRow>();
  for (const e of edges) {
    const key = `${e.src}|${e.dst}|${e.type}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { ...e });
      continue;
    }
    existing.weight = Math.max(existing.weight, e.weight);
    existing.evidenceCount += e.evidenceCount;
  }
  return [...byKey.values()];
}

export async function upsertEdges(edges: readonly EdgeRow[], db: Pool = getPool()): Promise<number> {
  return insertBatch(
    db, "wallet_edge",
    ["src", "dst", "type", "weight", "evidence_count", "updated_at"],
    dedupeEdges(edges).map((e) => [e.src, e.dst, e.type, e.weight, e.evidenceCount, new Date()]),
    `(src, dst, type) DO UPDATE SET
       weight = GREATEST(wallet_edge.weight, EXCLUDED.weight),
       evidence_count = wallet_edge.evidence_count + EXCLUDED.evidence_count,
       updated_at = EXCLUDED.updated_at`,
  );
}

export async function listEdges(minWeight: number, db: Pool = getPool()): Promise<EdgeRow[]> {
  const { rows } = await db.query<{ src: string; dst: string; type: EdgeType; weight: number; evidence_count: number }>(
    `SELECT e.src, e.dst, e.type, e.weight, e.evidence_count
       FROM wallet_edge e
       LEFT JOIN wallet ws ON ws.address = e.src
       LEFT JOIN wallet wd ON wd.address = e.dst
      WHERE e.weight >= $1
        AND COALESCE(ws.is_excluded, false) = false
        AND COALESCE(wd.is_excluded, false) = false`,
    [minWeight],
  );
  return rows.map((r) => ({ src: r.src, dst: r.dst, type: r.type, weight: r.weight, evidenceCount: r.evidence_count }));
}

/**
 * Раздел 5 ТЗ: обязательные исключения. Ручной список плюс эвристика
 * «>10 000 контрагентов» — без них граф схлопнется в один компонент.
 */
export async function markExcluded(addresses: readonly string[], label: string, db: Pool = getPool()): Promise<number> {
  if (addresses.length === 0) return 0;
  // DISTINCT обязателен: списки исключений собираются из нескольких
  // источников и пересекаются (Jupiter и служебные адреса pump.fun есть
  // и в общем списке, и в списке сервисов). Postgres не позволяет
  // ON CONFLICT DO UPDATE тронуть одну строку дважды в одной команде.
  const { rowCount } = await db.query(
    `INSERT INTO wallet (address, first_seen_slot, is_excluded, label)
       SELECT DISTINCT unnest($1::text[]), 0, true, $2
     ON CONFLICT (address) DO UPDATE SET is_excluded = true, label = COALESCE(wallet.label, EXCLUDED.label)`,
    [addresses, label],
  );
  return rowCount ?? 0;
}

export async function excludeByDegree(threshold: number, db: Pool = getPool()): Promise<number> {
  const { rows } = await db.query<{ address: string }>(
    `WITH degree AS (
       SELECT src AS address, COUNT(DISTINCT dst) AS peers FROM transfer GROUP BY 1
       UNION ALL
       SELECT dst AS address, COUNT(DISTINCT src) AS peers FROM transfer GROUP BY 1
     ), agg AS (SELECT address, SUM(peers) AS peers FROM degree GROUP BY 1)
     SELECT address FROM agg WHERE peers > $1`,
    [threshold],
  );
  return markExcluded(rows.map((r) => r.address), "high_degree", db);
}

export async function excludedAddresses(db: Pool = getPool()): Promise<Set<string>> {
  const { rows } = await db.query<{ address: string }>("SELECT address FROM wallet WHERE is_excluded");
  return new Set(rows.map((r) => r.address));
}
