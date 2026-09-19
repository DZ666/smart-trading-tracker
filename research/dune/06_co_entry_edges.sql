-- Экспорт: research/data/edges_co_entry.csv
-- Раздел 5 ТЗ, ребро типа co_entry: коэффициент Жаккара по множеству токенов,
-- купленных в пределах N слотов друг от друга. Вес средний, нужен порог
-- по числу пересечений.
--
-- Это ребро опасное: оно склеивает половину сети в один кластер, если
-- применять его без разбора. Поэтому в union-find оно идёт второй фазой
-- и только между компонентами, у которых уже есть сильная связь внутри
-- (см. buildClusters в packages/core/src/dsu.ts).

WITH params AS (
  SELECT DATE '2026-03-01' AS period_start,
         DATE '2026-07-01' AS period_end,
         5  AS co_entry_slot_window,
         3  AS min_shared_tokens
),

early_entries AS (
  SELECT DISTINCT
    t.trader_id                 AS wallet,
    t.token_bought_mint_address AS mint,
    MIN(t.block_slot) OVER (PARTITION BY t.trader_id, t.token_bought_mint_address) AS entry_slot
  FROM dex_solana.trades t
  JOIN pumpdotfun_solana.pump_call_create c
    ON c.account_mint = t.token_bought_mint_address
  , params p
  WHERE c.call_block_time >= p.period_start AND c.call_block_time < p.period_end
    AND t.block_slot BETWEEN c.call_block_slot AND c.call_block_slot + 20
),

pairs AS (
  SELECT
    a.wallet AS src,
    b.wallet AS dst,
    COUNT(DISTINCT a.mint) AS shared_tokens
  FROM early_entries a
  JOIN early_entries b
    ON a.mint = b.mint
   AND a.wallet < b.wallet
   AND ABS(a.entry_slot - b.entry_slot) <= (SELECT co_entry_slot_window FROM params)
  GROUP BY 1, 2
  HAVING COUNT(DISTINCT a.mint) >= (SELECT min_shared_tokens FROM params)
),

totals AS (
  SELECT wallet, COUNT(DISTINCT mint) AS token_count FROM early_entries GROUP BY 1
)

SELECT
  p.src,
  p.dst,
  'co_entry' AS type,
  -- Жаккар: пересечение / объединение
  CAST(p.shared_tokens AS DOUBLE)
    / (ta.token_count + tb.token_count - p.shared_tokens) AS weight,
  p.shared_tokens AS evidence_count,
  ta.token_count AS src_tokens,
  tb.token_count AS dst_tokens
FROM pairs p
JOIN totals ta ON ta.wallet = p.src
JOIN totals tb ON tb.wallet = p.dst
WHERE CAST(p.shared_tokens AS DOUBLE)
      / (ta.token_count + tb.token_count - p.shared_tokens) >= 0.25
ORDER BY 4 DESC
