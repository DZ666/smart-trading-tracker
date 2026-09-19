-- Экспорт: research/data/edges_cex.csv
-- Раздел 5 ТЗ, ребро типа cex_deposit: два кошелька шлют вывод
-- на один и тот же депозит-адрес биржи. Вес высокий.
--
-- Логика: депозит-адрес биржи персональный, поэтому общий депозит —
-- это один и тот же человек, даже если торговые кошельки разные.
-- Сам депозит-адрес в кластер не входит, он только доказательство связи.

WITH params AS (
  SELECT DATE '2026-03-01' AS period_start,
         DATE '2026-07-01' AS period_end
),

subjects AS (
  SELECT DISTINCT c.call_tx_signer AS wallet
  FROM pumpdotfun_solana.pump_call_create c, params p
  WHERE c.call_block_time >= p.period_start AND c.call_block_time < p.period_end
),

outgoing AS (
  SELECT
    t.from_owner AS wallet,
    t.to_owner   AS deposit,
    COUNT(*)     AS transfers,
    MAX(t.block_time) AS last_at
  FROM tokens_solana.transfers t
  JOIN subjects s ON s.wallet = t.from_owner
  , params p
  WHERE t.block_time >= p.period_start AND t.block_time < p.period_end
    AND t.to_owner IS NOT NULL
  GROUP BY 1, 2
),

-- депозит-адрес биржи: много входящих отправителей, но не тысячи
-- (тысячи — это уже горячий кошелёк биржи, он всех склеит)
deposits AS (
  SELECT deposit, COUNT(DISTINCT wallet) AS senders
  FROM outgoing GROUP BY 1
  HAVING COUNT(DISTINCT wallet) BETWEEN 2 AND 20
)

SELECT
  a.wallet        AS src,
  b.wallet        AS dst,
  'cex_deposit'   AS type,
  0.9             AS weight,
  LEAST(a.transfers, b.transfers) AS evidence_count,
  a.deposit       AS evidence_address
FROM outgoing a
JOIN outgoing b ON a.deposit = b.deposit AND a.wallet < b.wallet
JOIN deposits d ON d.deposit = a.deposit
ORDER BY 1, 2
