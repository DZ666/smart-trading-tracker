import { getPool, withTx, type Pool } from "../index.js";
import { insertBatch } from "./batch.js";

export interface ClusterVersion { computedAt: Date; clusterCount: number; walletCount: number }

/**
 * Раздел 5 ТЗ: ежедневная пересборка пишет НОВУЮ версию.
 * Старые версии не удаляем — без них бэктест начнёт заглядывать вперёд
 * (раздел 10), потому что сегодняшний состав кластера в прошлом был другим.
 */
export async function writeClusterVersion(
  clusters: ReadonlyMap<string, readonly string[]>,
  computedAt = new Date(),
): Promise<ClusterVersion> {
  return withTx(async (client) => {
    const clusterRows: unknown[][] = [];
    const memberRows: unknown[][] = [];
    for (const [id, members] of clusters) {
      clusterRows.push([id, members.length, computedAt]);
      for (const w of members) memberRows.push([id, w, computedAt]);
    }
    await insertBatch(client, "cluster", ["id", "member_count", "computed_at"], clusterRows,
      `(id) DO UPDATE SET member_count = EXCLUDED.member_count, computed_at = EXCLUDED.computed_at`);
    await insertBatch(client, "cluster_member", ["cluster_id", "wallet", "joined_at"], memberRows,
      "(cluster_id, wallet) DO NOTHING");

    await client.query(
      `UPDATE cluster c SET
         first_seen = sub.first_seen,
         last_active = sub.last_active
       FROM (
         SELECT m.cluster_id, MIN(t.block_time) AS first_seen, MAX(t.block_time) AS last_active
           FROM cluster_member m JOIN trade t ON t.wallet = m.wallet
          GROUP BY m.cluster_id
       ) sub
       WHERE c.id = sub.cluster_id`,
    );

    return { computedAt, clusterCount: clusterRows.length, walletCount: memberRows.length };
  });
}

export async function clusterOfWallet(wallet: string, db: Pool = getPool()): Promise<string | null> {
  const { rows } = await db.query<{ cluster_id: string }>(
    "SELECT cluster_id FROM cluster_member WHERE wallet = $1 LIMIT 1", [wallet]);
  return rows[0]?.cluster_id ?? null;
}

export async function clusterMembers(clusterId: string, db: Pool = getPool()): Promise<string[]> {
  const { rows } = await db.query<{ wallet: string }>(
    "SELECT wallet FROM cluster_member WHERE cluster_id = $1", [clusterId]);
  return rows.map((r) => r.wallet);
}

/** Раздел 5 ТЗ: здоровое распределение — много кластеров по 2–15 кошельков. */
export async function clusterSizeHistogram(db: Pool = getPool()): Promise<Record<string, number>> {
  const { rows } = await db.query<{ bucket: string; n: string }>(
    `SELECT CASE
              WHEN member_count <= 5 THEN '2-5'
              WHEN member_count <= 15 THEN '6-15'
              WHEN member_count <= 50 THEN '16-50'
              WHEN member_count <= 200 THEN '51-200'
              ELSE '200+' END AS bucket,
            COUNT(*)::text AS n
       FROM cluster GROUP BY 1 ORDER BY 1`,
  );
  return Object.fromEntries(rows.map((r) => [r.bucket, Number(r.n)]));
}
