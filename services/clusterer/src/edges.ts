import { getPool, upsertEdges, type EdgeRow } from "@stt/db";
import type { ClusterThresholds } from "./thresholds.js";

/**
 * Раздел 5 ТЗ: каждый тип ребра — свой воркер.
 * Все четыре считаются в SQL: перекладывать миллионы трансферов в Node
 * ради группировки бессмысленно, а инкрементальность даёт срез по времени.
 */

export interface EdgeBuildResult { type: string; edges: number }

/** funding: первые входящие SOL-трансферы. Вес высокий, почти детерминирующий. */
export async function buildFundingEdges(t: ClusterThresholds, since: Date): Promise<EdgeBuildResult> {
  const { rows } = await getPool().query<{ src: string; dst: string }>(
    `WITH degree AS (
       SELECT funded_by AS funder, COUNT(*) AS out_degree
         FROM wallet WHERE funded_by IS NOT NULL GROUP BY 1
     )
     SELECT w.funded_by AS src, w.address AS dst
       FROM wallet w
       JOIN degree d ON d.funder = w.funded_by
       LEFT JOIN wallet f ON f.address = w.funded_by
      WHERE w.funded_by IS NOT NULL
        AND w.funded_at >= $1
        AND d.out_degree <= $2
        AND COALESCE(w.is_excluded, false) = false
        AND COALESCE(f.is_excluded, false) = false`,
    [since, t.maxFunderOutDegree],
  );
  const edges: EdgeRow[] = rows.map((r) => ({ src: r.src, dst: r.dst, type: "funding", weight: 1, evidenceCount: 1 }));
  await upsertEdges(edges);
  return { type: "funding", edges: edges.length };
}

/** cex_deposit: два кошелька шлют вывод на один и тот же депозит-адрес биржи. */
export async function buildCexDepositEdges(t: ClusterThresholds, since: Date): Promise<EdgeBuildResult> {
  const { rows } = await getPool().query<{ src: string; dst: string; evidence: string }>(
    `WITH outgoing AS (
       SELECT src AS wallet, dst AS deposit, COUNT(*) AS n
         FROM transfer
        WHERE mint = 'native' AND block_time >= $1
        GROUP BY 1, 2
     ),
     deposits AS (
       SELECT deposit FROM outgoing
        GROUP BY deposit
       HAVING COUNT(DISTINCT wallet) BETWEEN $2 AND $3
     )
     -- Группировка обязательна: два кошелька могут слать на несколько
     -- общих депозитов, и без неё одна и та же пара приходит по разу
     -- на каждый депозит. Заодно число общих депозитов — более честная
     -- мера силы связи, чем число переводов на один из них.
     SELECT a.wallet AS src, b.wallet AS dst,
            COUNT(DISTINCT a.deposit)::text AS evidence
       FROM outgoing a
       JOIN outgoing b ON a.deposit = b.deposit AND a.wallet < b.wallet
       JOIN deposits d ON d.deposit = a.deposit
       LEFT JOIN wallet wa ON wa.address = a.wallet
       LEFT JOIN wallet wb ON wb.address = b.wallet
      WHERE COALESCE(wa.is_excluded, false) = false
        AND COALESCE(wb.is_excluded, false) = false
      GROUP BY a.wallet, b.wallet`,
    [since, t.cexDepositMinSenders, t.cexDepositMaxSenders],
  );
  const edges: EdgeRow[] = rows.map((r) => ({
    src: r.src, dst: r.dst, type: "cex_deposit", weight: 0.9, evidenceCount: Number(r.evidence),
  }));
  await upsertEdges(edges);
  return { type: "cex_deposit", edges: edges.length };
}

/**
 * co_entry: коэффициент Жаккара по токенам, купленным в пределах N слотов.
 * Вес средний. Порог по числу пересечений обязателен: без него два кошелька,
 * случайно купившие один и тот же хайповый токен, окажутся «одной командой».
 */
export async function buildCoEntryEdges(t: ClusterThresholds, since: Date): Promise<EdgeBuildResult> {
  const { rows } = await getPool().query<{ src: string; dst: string; weight: number; shared: string }>(
    `WITH entries AS (
       SELECT r.wallet, r.mint, r.entry_slot
         FROM token_role r
         JOIN token tk ON tk.mint = r.mint
         LEFT JOIN wallet w ON w.address = r.wallet
        WHERE r.role IN ('dev','bundler','sniper')
          AND tk.created_at >= $1
          AND COALESCE(w.is_excluded, false) = false
     ),
     totals AS (SELECT wallet, COUNT(DISTINCT mint) AS token_count FROM entries GROUP BY 1),
     pairs AS (
       SELECT a.wallet AS src, b.wallet AS dst, COUNT(DISTINCT a.mint) AS shared
         FROM entries a
         JOIN entries b
           ON a.mint = b.mint AND a.wallet < b.wallet
          AND ABS(a.entry_slot - b.entry_slot) <= $2
        GROUP BY 1, 2
       HAVING COUNT(DISTINCT a.mint) >= $3
     )
     SELECT p.src, p.dst, p.shared::text AS shared,
            p.shared::double precision / (ta.token_count + tb.token_count - p.shared) AS weight
       FROM pairs p
       JOIN totals ta ON ta.wallet = p.src
       JOIN totals tb ON tb.wallet = p.dst
      WHERE p.shared::double precision / (ta.token_count + tb.token_count - p.shared) >= $4`,
    [since, t.coEntrySlotWindow, t.coEntryMinSharedTokens, t.coEntryMinJaccard],
  );
  const edges: EdgeRow[] = rows.map((r) => ({
    src: r.src, dst: r.dst, type: "co_entry", weight: r.weight, evidenceCount: Number(r.shared),
  }));
  await upsertEdges(edges);
  return { type: "co_entry", edges: edges.length };
}

/**
 * fingerprint: совпадение priority fee, размера покупки в лампортах и
 * Jito tip. Вес низкий — это подтверждение, а не основание для склейки,
 * поэтому в DSU такие рёбра не участвуют (см. buildClusters).
 */
export async function buildFingerprintEdges(t: ClusterThresholds, since: Date): Promise<EdgeBuildResult> {
  const { rows } = await getPool().query<{ src: string; dst: string; matches: string }>(
    `WITH fp AS (
       SELECT wallet, priority_fee, sol_amount, jito_tip, COUNT(*) AS n
         FROM trade
        WHERE side = 'buy' AND block_time >= $1 AND priority_fee > 0
        GROUP BY 1, 2, 3, 4
     )
     SELECT a.wallet AS src, b.wallet AS dst, COUNT(*)::text AS matches
       FROM fp a
       JOIN fp b ON a.priority_fee = b.priority_fee
                AND a.sol_amount = b.sol_amount
                AND a.jito_tip = b.jito_tip
                AND a.wallet < b.wallet
      GROUP BY 1, 2
     HAVING COUNT(*) >= $2`,
    [since, t.fingerprintMinMatches],
  );
  const edges: EdgeRow[] = rows.map((r) => ({
    src: r.src, dst: r.dst, type: "fingerprint", weight: 0.2, evidenceCount: Number(r.matches),
  }));
  await upsertEdges(edges);
  return { type: "fingerprint", edges: edges.length };
}
