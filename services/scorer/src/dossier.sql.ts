/**
 * Раздел 6 ТЗ: досье кластера как запускающей команды.
 *
 * Всё считается в SQL одним проходом, включая медианы (percentile_cont):
 * выгружать историю сделок в Node ради медианы — худший способ потратить
 * память на машине, где рядом живёт индексер.
 *
 * Принципиальные решения, зашитые в запрос:
 *  - кластер считается запускающим токен, если его участник — dev,
 *    либо участники держат больше порога supply по роли bundler;
 *  - «судьба» токена меряется в SOL и в множителях к цене старта,
 *    а не в USD: курс доллара к делу не относится;
 *  - median_dev_exit_multiple — на каком множителе кластер сам сбрасывает
 *    supply. Это входной параметр правил выхода раздела 8, а не справка.
 */
export const DOSSIER_SQL = `
WITH member AS (
  SELECT cluster_id, wallet FROM cluster_member
),

-- Токены, которые кластер запустил сам
launches AS (
  SELECT DISTINCT m.cluster_id, t.mint
    FROM token t
    JOIN member m ON m.wallet = t.creator
),

-- Токены, где кластер суммарно взял больше порога supply как бандлер
bundled AS (
  SELECT m.cluster_id, r.mint
    FROM token_role r
    JOIN member m ON m.wallet = r.wallet
   WHERE r.role = 'bundler'
   GROUP BY m.cluster_id, r.mint
  HAVING SUM(r.supply_pct) >= $1
),

cluster_launch AS (
  SELECT cluster_id, mint FROM launches
  UNION
  SELECT cluster_id, mint FROM bundled
),

-- Ранние входы в ЧУЖИЕ токены: инсайдеры без роли dev (раздел 6)
early_entry AS (
  SELECT DISTINCT m.cluster_id, r.mint
    FROM token_role r
    JOIN member m ON m.wallet = r.wallet
   WHERE r.role IN ('bundler','sniper')
     AND NOT EXISTS (SELECT 1 FROM cluster_launch cl
                      WHERE cl.cluster_id = m.cluster_id AND cl.mint = r.mint)
),

-- Судьба каждого токена: старт, пик, время до пика, смерть
token_stat AS (
  SELECT
    tr.mint,
    MIN(tr.block_time)                                            AS first_trade_at,
    MAX(tr.block_time)                                            AS last_trade_at,
    (ARRAY_AGG(tr.price_sol ORDER BY tr.block_time, tr.slot))[1]  AS start_price,
    MAX(tr.price_sol)                                             AS peak_price,
    (ARRAY_AGG(tr.block_time ORDER BY tr.price_sol DESC))[1]      AS peak_at,
    SUM(tr.sol_amount)                                            AS volume
  FROM trade tr
  GROUP BY tr.mint
),

token_fate AS (
  SELECT
    s.mint,
    tk.migrated_at,
    tk.created_at,
    s.start_price,
    s.peak_price,
    CASE WHEN s.start_price > 0
         THEN s.peak_price::double precision / s.start_price::double precision END AS peak_multiple,
    EXTRACT(EPOCH FROM (s.peak_at - s.first_trade_at))            AS time_to_peak_sec,
    EXTRACT(EPOCH FROM (s.last_trade_at - s.first_trade_at))      AS lifetime_sec,
    -- rug: прожил меньше часа и не вырос даже вдвое
    (EXTRACT(EPOCH FROM (s.last_trade_at - s.first_trade_at)) < 3600
      AND COALESCE(s.peak_price::double precision / NULLIF(s.start_price::double precision, 0), 0) < 2) AS is_rug
  FROM token_stat s
  JOIN token tk ON tk.mint = s.mint
),

-- Позиции кластера по каждому токену: вход, выход, реализованный PnL
cluster_position AS (
  SELECT
    m.cluster_id,
    tr.mint,
    SUM(tr.sol_amount)   FILTER (WHERE tr.side = 'buy')  AS bought_sol,
    SUM(tr.sol_amount)   FILTER (WHERE tr.side = 'sell') AS sold_sol,
    SUM(tr.token_amount) FILTER (WHERE tr.side = 'buy')  AS bought_tokens,
    SUM(tr.token_amount) FILTER (WHERE tr.side = 'sell') AS sold_tokens,
    MIN(tr.block_time)   FILTER (WHERE tr.side = 'buy')  AS entered_at,
    MAX(tr.block_time)   FILTER (WHERE tr.side = 'sell') AS exited_at,
    -- множитель, на котором кластер сам сбрасывает supply
    AVG(tr.price_sol::double precision) FILTER (WHERE tr.side = 'sell') AS avg_exit_price
  FROM trade tr
  JOIN member m ON m.wallet = tr.wallet
  GROUP BY m.cluster_id, tr.mint
),

position_metrics AS (
  SELECT
    p.cluster_id,
    p.mint,
    p.bought_sol,
    p.sold_sol,
    (p.sold_sol - p.bought_sol)                                        AS pnl_sol,
    CASE WHEN p.bought_sol > 0
         THEN (p.sold_sol - p.bought_sol)::double precision / p.bought_sol::double precision END AS roi,
    EXTRACT(EPOCH FROM (p.exited_at - p.entered_at))                   AS hold_sec,
    CASE WHEN f.start_price > 0 AND p.avg_exit_price IS NOT NULL
         THEN p.avg_exit_price / f.start_price::double precision END   AS exit_multiple,
    -- держит ли после миграции: на момент миграции продано не всё
    CASE WHEN f.migrated_at IS NOT NULL
         THEN (COALESCE(p.sold_tokens, 0) < COALESCE(p.bought_tokens, 0) * 0.9) END AS holds_after_migration
  FROM cluster_position p
  JOIN token_fate f ON f.mint = p.mint
  WHERE p.bought_sol > 0 AND p.sold_sol > 0   -- незакрытые позиции в PnL не идут
),

launch_metrics AS (
  SELECT
    cl.cluster_id,
    COUNT(DISTINCT cl.mint)                                                     AS launch_count,
    COUNT(DISTINCT cl.mint) FILTER (WHERE f.migrated_at IS NOT NULL)            AS migrated_count,
    COUNT(DISTINCT cl.mint) FILTER (WHERE f.created_at > now() - interval '60 days') AS launches_60d,
    MAX(f.created_at)                                                           AS last_launch_at,
    percentile_cont(0.5) WITHIN GROUP (ORDER BY f.peak_multiple)                AS median_peak_multiple,
    percentile_cont(0.5) WITHIN GROUP (ORDER BY f.time_to_peak_sec)             AS median_time_to_peak_sec,
    AVG(CASE WHEN f.is_rug THEN 1.0 ELSE 0.0 END)                               AS rug_rate
  FROM cluster_launch cl
  JOIN token_fate f ON f.mint = cl.mint
  GROUP BY cl.cluster_id
),

entry_metrics AS (
  SELECT cluster_id, COUNT(DISTINCT mint) AS early_entry_count
  FROM early_entry GROUP BY cluster_id
),

supply_metrics AS (
  SELECT m.cluster_id, r.mint, SUM(r.supply_pct) AS pct
    FROM token_role r JOIN member m ON m.wallet = r.wallet
   WHERE r.role IN ('dev','bundler')
   GROUP BY m.cluster_id, r.mint
),

pnl_metrics AS (
  SELECT
    cluster_id,
    SUM(pnl_sol)                                                   AS realized_pnl_sol,
    percentile_cont(0.5) WITHIN GROUP (ORDER BY roi)               AS median_roi,
    AVG(CASE WHEN pnl_sol > 0 THEN 1.0 ELSE 0.0 END)               AS win_rate,
    COUNT(*)                                                       AS trade_count,
    percentile_cont(0.5) WITHIN GROUP (ORDER BY hold_sec)          AS median_hold_sec,
    SUM(roi * bought_sol::double precision) / NULLIF(SUM(bought_sol::double precision), 0) AS size_weighted_roi,
    percentile_cont(0.5) WITHIN GROUP (ORDER BY exit_multiple)     AS median_dev_exit_multiple,
    AVG(CASE WHEN holds_after_migration THEN 1.0
             WHEN holds_after_migration IS NULL THEN NULL ELSE 0.0 END) AS dev_holds_after_migration
  FROM position_metrics
  GROUP BY cluster_id
)

SELECT
  c.id                                                    AS cluster_id,
  c.member_count,
  COALESCE(lm.launch_count, 0)                            AS launch_count,
  COALESCE(lm.launches_60d, 0)                            AS launches_60d,
  COALESCE(em.early_entry_count, 0)                       AS early_entry_count,
  CASE WHEN COALESCE(lm.launch_count,0) > 0
       THEN lm.migrated_count::double precision / lm.launch_count END AS migration_rate,
  lm.median_peak_multiple,
  lm.median_time_to_peak_sec,
  COALESCE(lm.rug_rate, 0)                                AS rug_rate,
  lm.last_launch_at,
  (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY pct)
     FROM supply_metrics s WHERE s.cluster_id = c.id)     AS bundle_supply_pct,
  COALESCE(pm.realized_pnl_sol, 0)::text                  AS realized_pnl_sol,
  COALESCE(pm.median_roi, 0)                              AS median_roi,
  COALESCE(pm.win_rate, 0)                                AS win_rate,
  COALESCE(pm.trade_count, 0)                             AS trade_count,
  COALESCE(pm.median_hold_sec, 0)                         AS median_hold_sec,
  COALESCE(pm.size_weighted_roi, 0)                       AS size_weighted_roi,
  pm.median_dev_exit_multiple,
  COALESCE(pm.dev_holds_after_migration, 0)               AS dev_holds_after_migration
FROM cluster c
LEFT JOIN launch_metrics lm ON lm.cluster_id = c.id
LEFT JOIN entry_metrics  em ON em.cluster_id = c.id
LEFT JOIN pnl_metrics    pm ON pm.cluster_id = c.id
WHERE COALESCE(lm.launch_count, 0) + COALESCE(em.early_entry_count, 0) > 0
`;
