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

/**
 * Пересчёт сводки переводов по кластерам (таблица cluster_flow).
 *
 * Запускается в конце кластеризации. Считать это в обработчике запроса
 * нельзя: величина глобальная — топ кластеров по объёму переводов, — и
 * ради шестидесяти строк пришлось бы агрегировать всю таблицу переводов
 * на каждое открытие экрана.
 *
 * Переводы разложены по кошелькам одним проходом через UNION ALL, а не
 * джойном с условием «src = wallet OR dst = wallet»: OR в условии
 * соединения не даёт планировщику взять ни один из двух индексов и
 * превращает запрос в полное сканирование.
 *
 * Перевод между двумя кошельками одного кластера попадает в сумму
 * дважды — по одному разу с каждой стороны. Так же считал и прежний
 * запрос; это внутренний оборот, и для сортировки «где движение денег
 * заметнее» он ведёт себя правильно.
 */
export async function refreshClusterFlows(db: Pool = getPool()): Promise<number> {
  const { rowCount } = await db.query(
    `WITH side AS (
       SELECT src AS wallet, amount FROM transfer WHERE mint = 'native'
       UNION ALL
       SELECT dst AS wallet, amount FROM transfer WHERE mint = 'native'
     ),
     per_wallet AS (
       SELECT wallet, COUNT(*) AS transfers, SUM(amount) AS sol FROM side GROUP BY wallet
     ),
     per_cluster AS (
       SELECT m.cluster_id, SUM(p.transfers) AS transfers, SUM(p.sol) AS sol
         FROM cluster_member m
         JOIN per_wallet p ON p.wallet = m.wallet
        GROUP BY m.cluster_id
     ),
     wiped AS (DELETE FROM cluster_flow WHERE cluster_id NOT IN (SELECT cluster_id FROM per_cluster))
     INSERT INTO cluster_flow (cluster_id, transfers, sol, computed_at)
     SELECT cluster_id, transfers, sol, now() FROM per_cluster
     ON CONFLICT (cluster_id) DO UPDATE
       SET transfers = EXCLUDED.transfers, sol = EXCLUDED.sol, computed_at = EXCLUDED.computed_at`,
  );
  return rowCount ?? 0;
}
