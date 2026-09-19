-- Экспорт: research/data/exclusions.csv
-- Раздел 5 ТЗ: обязательные исключения до кластеризации.
-- Этот запрос ищет адреса с аномальной степенью в графе — top 0.01% по
-- числу связей. Они не попадают в кластеры ни при каких порогах.
--
-- Точка, где проект чаще всего умирает: один незаблокированный сервисный
-- адрес склеивает половину сети. Дешевле перестраховаться и исключить лишнее.

WITH params AS (
  SELECT DATE '2026-03-01' AS period_start,
         DATE '2026-07-01' AS period_end
),

counterparties AS (
  SELECT from_owner AS address, COUNT(DISTINCT to_owner) AS peers
  FROM tokens_solana.transfers, params p
  WHERE block_time >= p.period_start AND block_time < p.period_end
    AND from_owner IS NOT NULL
  GROUP BY 1
  UNION ALL
  SELECT to_owner AS address, COUNT(DISTINCT from_owner) AS peers
  FROM tokens_solana.transfers, params p
  WHERE block_time >= p.period_start AND block_time < p.period_end
    AND to_owner IS NOT NULL
  GROUP BY 1
),

agg AS (
  SELECT address, SUM(peers) AS peers FROM counterparties GROUP BY 1
)

SELECT address, peers, 'high_degree' AS reason
FROM agg
WHERE peers > 10000    -- эвристика ТЗ: >10 000 контрагентов
ORDER BY peers DESC
LIMIT 5000
