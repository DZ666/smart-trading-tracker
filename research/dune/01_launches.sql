-- Экспорт: research/data/launches.csv
-- Раздел 4 ТЗ: token. Все запуски pump.fun за период отбора + факт миграции.
-- Период A правим здесь и только здесь: остальные запросы ссылаются на те же даты.

WITH params AS (
  SELECT DATE '2026-03-01' AS period_start,
         DATE '2026-07-01' AS period_end
),

launches AS (
  SELECT
    c.account_mint                         AS mint,
    c.call_tx_signer                       AS creator,
    c.call_block_slot                      AS created_slot,
    c.call_block_time                      AS created_at,
    c.symbol                               AS symbol,
    c.name                                 AS name
  FROM pumpdotfun_solana.pump_call_create c, params p
  WHERE c.call_block_time >= p.period_start
    AND c.call_block_time <  p.period_end
),

-- Миграция: первая сделка по этому минту вне bonding curve pump.fun.
migration AS (
  SELECT
    t.token_bought_mint_address AS mint,
    MIN(t.block_time)           AS migrated_at,
    MIN_BY(t.project, t.block_time) AS migrated_to
  FROM dex_solana.trades t
  JOIN launches l ON l.mint = t.token_bought_mint_address
  WHERE t.project <> 'pumpdotfun'
    AND t.block_time >= l.created_at
  GROUP BY 1
)

SELECT
  l.mint,
  l.creator,
  l.created_slot,
  l.created_at,
  l.symbol,
  l.name,
  m.migrated_at,
  m.migrated_to
FROM launches l
LEFT JOIN migration m ON m.mint = l.mint
ORDER BY l.created_at
