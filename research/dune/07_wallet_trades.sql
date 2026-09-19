-- Экспорт: research/data/wallet_trades.csv
-- Сырые сделки кошельков-субъектов. Локальный research-CLI считает по ним
-- реализованный PnL кластера (раздел 6) и распределение результатов.
--
-- Экспорт большой. Если бесплатный тариф Dune режет по объёму — сузить период
-- или ограничить множество кошельков теми, что попали в кластеры после шага
-- `pnpm research -- cluster` (файл research/data/cluster_members.csv).

WITH params AS (
  SELECT DATE '2026-03-01' AS period_start,
         DATE '2026-07-01' AS period_end
),

subjects AS (
  SELECT DISTINCT wallet FROM (
    SELECT c.call_tx_signer AS wallet
    FROM pumpdotfun_solana.pump_call_create c, params p
    WHERE c.call_block_time >= p.period_start AND c.call_block_time < p.period_end
    UNION ALL
    SELECT t.trader_id
    FROM dex_solana.trades t
    JOIN pumpdotfun_solana.pump_call_create c
      ON c.account_mint = t.token_bought_mint_address
     AND t.block_slot BETWEEN c.call_block_slot AND c.call_block_slot + 20
    , params p
    WHERE c.call_block_time >= p.period_start AND c.call_block_time < p.period_end
  )
)

SELECT
  t.tx_id            AS signature,
  t.trader_id        AS wallet,
  CASE WHEN t.token_sold_mint_address = 'So11111111111111111111111111111111111111112'
       THEN t.token_bought_mint_address ELSE t.token_sold_mint_address END AS mint,
  CASE WHEN t.token_sold_mint_address = 'So11111111111111111111111111111111111111112'
       THEN 'buy' ELSE 'sell' END AS side,
  CASE WHEN t.token_sold_mint_address = 'So11111111111111111111111111111111111111112'
       THEN t.token_sold_amount ELSE t.token_bought_amount END AS sol_amount,
  CASE WHEN t.token_sold_mint_address = 'So11111111111111111111111111111111111111112'
       THEN t.token_bought_amount ELSE t.token_sold_amount END AS token_amount,
  t.block_slot,
  t.block_time,
  t.project AS venue
FROM dex_solana.trades t
JOIN subjects s ON s.wallet = t.trader_id
, params p
WHERE t.block_time >= p.period_start AND t.block_time < p.period_end
  AND 'So11111111111111111111111111111111111111112'
      IN (t.token_bought_mint_address, t.token_sold_mint_address)
ORDER BY t.block_time
