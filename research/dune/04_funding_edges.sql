-- Экспорт: research/data/edges_funding.csv
-- Раздел 5 ТЗ, ребро типа funding: первые входящие SOL-трансферы на кошелёк.
-- Вес высокий, почти детерминирующий: кошелёк, который кто-то пополнил первым,
-- почти всегда принадлежит тому же, кто пополнил.
--
-- ВАЖНО: до кластеризации выкидываем CEX, роутеры и адреса с аномальной степенью,
-- иначе весь граф схлопнется в один компонент через Binance.

WITH params AS (
  SELECT DATE '2026-03-01' AS period_start,
         DATE '2026-07-01' AS period_end
),

-- кошельки, которые нас вообще интересуют: девы, бандлеры и снайперы
subjects AS (
  SELECT DISTINCT wallet FROM (
    SELECT c.call_tx_signer AS wallet
    FROM pumpdotfun_solana.pump_call_create c, params p
    WHERE c.call_block_time >= p.period_start AND c.call_block_time < p.period_end
    UNION ALL
    SELECT t.trader_id AS wallet
    FROM dex_solana.trades t
    JOIN pumpdotfun_solana.pump_call_create c
      ON c.account_mint = t.token_bought_mint_address
     AND t.block_slot BETWEEN c.call_block_slot AND c.call_block_slot + 20
    , params p
    WHERE c.call_block_time >= p.period_start AND c.call_block_time < p.period_end
  )
),

incoming AS (
  SELECT
    a.address                                   AS wallet,
    a.tx_signer                                 AS funder,
    a.block_time,
    a.balance_change / 1e9                      AS sol_in,
    ROW_NUMBER() OVER (PARTITION BY a.address ORDER BY a.block_time) AS rn
  FROM solana.account_activity a
  JOIN subjects s ON s.wallet = a.address
  WHERE a.balance_change > 0
    AND a.tx_signer <> a.address
    AND a.block_time < (SELECT period_end FROM params)
),

-- эвристика раздела 5: адрес с тысячами контрагентов — сервисный, не человек
degree AS (
  SELECT funder, COUNT(DISTINCT wallet) AS out_degree
  FROM incoming GROUP BY 1
)

SELECT
  i.funder     AS src,
  i.wallet     AS dst,
  'funding'    AS type,
  1.0          AS weight,
  1            AS evidence_count,
  i.sol_in,
  i.block_time AS first_funded_at,
  d.out_degree
FROM incoming i
JOIN degree d ON d.funder = i.funder
WHERE i.rn = 1
  AND d.out_degree <= 100   -- выше порога — почти наверняка биржа или дистрибьютор
ORDER BY i.block_time
