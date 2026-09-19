-- Экспорт: research/data/token_fate.csv
-- Раздел 6 ТЗ: судьба каждого запущенного токена.
-- Считаем в SOL, не в USD: доллар тут только добавляет шум курса.
-- Главные поля — peak_multiple и time_to_peak_sec: первое отвечает
-- «сколько давали заработать», второе — «успеем ли выйти вообще».

WITH params AS (
  SELECT DATE '2026-03-01' AS period_start,
         DATE '2026-07-01' AS period_end
),

launches AS (
  SELECT c.account_mint AS mint, c.call_block_slot AS created_slot, c.call_block_time AS created_at
  FROM pumpdotfun_solana.pump_call_create c, params p
  WHERE c.call_block_time >= p.period_start AND c.call_block_time < p.period_end
),

-- Цена в SOL за токен по каждой сделке
priced AS (
  SELECT
    t.block_time,
    t.block_slot,
    COALESCE(t.token_bought_mint_address, t.token_sold_mint_address) AS mint,
    CASE
      WHEN t.token_sold_mint_address = 'So11111111111111111111111111111111111111112'
        THEN t.token_sold_amount / NULLIF(t.token_bought_amount, 0)
      ELSE t.token_bought_amount / NULLIF(t.token_sold_amount, 0)
    END AS price_sol,
    CASE
      WHEN t.token_sold_mint_address = 'So11111111111111111111111111111111111111112'
        THEN t.token_sold_amount ELSE t.token_bought_amount
    END AS sol_volume
  FROM dex_solana.trades t
  JOIN launches l
    ON l.mint IN (t.token_bought_mint_address, t.token_sold_mint_address)
  WHERE 'So11111111111111111111111111111111111111112'
        IN (t.token_bought_mint_address, t.token_sold_mint_address)
),

first_price AS (
  SELECT mint, MIN_BY(price_sol, block_time) AS start_price, MIN(block_time) AS first_trade_at
  FROM priced WHERE price_sol > 0 GROUP BY 1
),

peak AS (
  SELECT p.mint,
         MAX(p.price_sol)                     AS peak_price,
         MAX_BY(p.block_time, p.price_sol)    AS peak_at
  FROM priced p WHERE p.price_sol > 0 GROUP BY 1
),

activity AS (
  SELECT mint,
         COUNT(*)          AS trade_count,
         SUM(sol_volume)   AS volume_sol,
         MAX(block_time)   AS last_trade_at
  FROM priced GROUP BY 1
)

SELECT
  l.mint,
  l.created_at,
  f.start_price,
  pk.peak_price,
  pk.peak_price / NULLIF(f.start_price, 0)                          AS peak_multiple,
  DATE_DIFF('second', f.first_trade_at, pk.peak_at)                 AS time_to_peak_sec,
  DATE_DIFF('second', f.first_trade_at, a.last_trade_at)            AS lifetime_sec,
  a.trade_count,
  a.volume_sol,
  -- rug: пик достигнут почти мгновенно и торговля умерла в пределах часа
  CASE WHEN DATE_DIFF('second', f.first_trade_at, a.last_trade_at) < 3600
        AND pk.peak_price / NULLIF(f.start_price, 0) < 2
       THEN true ELSE false END                                     AS is_rug
FROM launches l
JOIN first_price f ON f.mint = l.mint
JOIN peak pk       ON pk.mint = l.mint
JOIN activity a    ON a.mint = l.mint
ORDER BY l.created_at
