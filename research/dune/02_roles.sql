-- Экспорт: research/data/roles.csv
-- Раздел 4 ТЗ: разметка ролей внутри токена.
-- dev      = подписант инструкции создания
-- bundler  = покупка в слоте создания или +1 (инсайдерский вход)
-- sniper   = слоты +2..+N (N в конфиге, здесь 20)
-- organic  = всё остальное
--
-- Порог bundler в слотах, а не в секундах: секунды плывут, слоты — нет.

WITH params AS (
  SELECT DATE '2026-03-01' AS period_start,
         DATE '2026-07-01' AS period_end,
         1  AS bundler_max_slot_delta,
         20 AS sniper_max_slot_delta
),

launches AS (
  SELECT c.account_mint AS mint,
         c.call_tx_signer AS creator,
         c.call_block_slot AS created_slot,
         c.call_block_time AS created_at
  FROM pumpdotfun_solana.pump_call_create c, params p
  WHERE c.call_block_time >= p.period_start
    AND c.call_block_time <  p.period_end
),

first_buys AS (
  SELECT
    t.token_bought_mint_address AS mint,
    t.trader_id                 AS wallet,
    MIN(t.block_slot)           AS entry_slot,
    MIN(t.block_time)           AS entry_time,
    SUM(t.token_bought_amount_raw) AS bought_raw,
    SUM(t.token_sold_amount)    AS spent_sol
  FROM dex_solana.trades t
  JOIN launches l ON l.mint = t.token_bought_mint_address
  WHERE t.block_slot BETWEEN l.created_slot AND l.created_slot + 100000
    AND t.token_sold_mint_address = 'So11111111111111111111111111111111111111112'
  GROUP BY 1, 2
),

total_bought AS (
  SELECT mint, SUM(bought_raw) AS total_raw FROM first_buys GROUP BY 1
)

SELECT
  f.mint,
  f.wallet,
  CASE
    WHEN f.wallet = l.creator THEN 'dev'
    WHEN f.entry_slot - l.created_slot <= p.bundler_max_slot_delta THEN 'bundler'
    WHEN f.entry_slot - l.created_slot <= p.sniper_max_slot_delta  THEN 'sniper'
    ELSE 'organic'
  END                                   AS role,
  f.entry_slot,
  f.entry_slot - l.created_slot         AS slot_delta,
  f.entry_time,
  f.spent_sol,
  CAST(f.bought_raw AS DOUBLE) / NULLIF(CAST(tb.total_raw AS DOUBLE), 0) AS supply_pct
FROM first_buys f
JOIN launches l    ON l.mint = f.mint
JOIN total_bought tb ON tb.mint = f.mint
CROSS JOIN params p
-- organic нам для ресёрча не нужен и раздувает экспорт в сотни раз
WHERE f.wallet = l.creator
   OR f.entry_slot - l.created_slot <= p.sniper_max_slot_delta
ORDER BY f.mint, f.entry_slot
