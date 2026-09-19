import { query } from "./db";

export interface ClusterRow {
  cluster_id: string;
  rank: number | null;
  member_count: number;
  launch_count: number;
  early_entry_count: number;
  migration_rate: number;
  median_peak_multiple: number;
  median_time_to_peak_sec: number;
  median_dev_exit_multiple: number;
  bundle_supply_pct: number;
  rug_rate: number;
  realized_pnl_sol: string;
  win_rate: number;
  is_active: boolean;
  reject_reason: string | null;
  last_launch_at: string | null;
}

export async function listClusters(onlyActive: boolean): Promise<ClusterRow[]> {
  return query<ClusterRow>(
    `WITH latest AS (SELECT MAX(computed_at) AS at FROM cluster_score)
     SELECT s.cluster_id, s.rank, c.member_count, s.launch_count, s.early_entry_count,
            s.migration_rate, s.median_peak_multiple, s.median_time_to_peak_sec,
            s.median_dev_exit_multiple, s.bundle_supply_pct, s.rug_rate,
            s.realized_pnl_sol::text AS realized_pnl_sol, s.win_rate, s.is_active,
            s.reject_reason, s.last_launch_at
       FROM cluster_score s
       CROSS JOIN latest
       JOIN cluster c ON c.id = s.cluster_id
      WHERE s.computed_at = latest.at
        AND ($1::boolean = false OR s.is_active)
      ORDER BY s.rank NULLS LAST, s.realized_pnl_sol DESC
      LIMIT 500`,
    [onlyActive],
  );
}

/** История метрик кластера по месяцам — спарклайны и графики карточки. */
export async function clusterHistory(clusterId: string) {
  return query<{ month: string; migration_rate: number; median_peak_multiple: number; pnl: string }>(
    `SELECT to_char(date_trunc('month', computed_at), 'YYYY-MM') AS month,
            AVG(migration_rate) AS migration_rate,
            AVG(median_peak_multiple) AS median_peak_multiple,
            MAX(realized_pnl_sol)::text AS pnl
       FROM cluster_score WHERE cluster_id = $1
      GROUP BY 1 ORDER BY 1`,
    [clusterId],
  );
}

export async function clusterWallets(clusterId: string) {
  return query<{ wallet: string; role: string | null; trades: string; first_seen: string | null }>(
    `SELECT m.wallet,
            (SELECT role FROM token_role r WHERE r.wallet = m.wallet
              ORDER BY CASE role WHEN 'dev' THEN 0 WHEN 'bundler' THEN 1 ELSE 2 END LIMIT 1) AS role,
            (SELECT COUNT(*)::text FROM trade t WHERE t.wallet = m.wallet) AS trades,
            w.funded_at::text AS first_seen
       FROM cluster_member m
       LEFT JOIN wallet w ON w.address = m.wallet
      WHERE m.cluster_id = $1
      ORDER BY 2, 1`,
    [clusterId],
  );
}

export async function clusterTokens(clusterId: string) {
  return query<{
    mint: string; symbol: string | null; created_at: string; migrated_at: string | null;
    peak_multiple: number | null; pnl: string;
  }>(
    `WITH member AS (SELECT wallet FROM cluster_member WHERE cluster_id = $1),
     mints AS (
       SELECT DISTINCT t.mint FROM token t JOIN member m ON m.wallet = t.creator
       UNION
       SELECT DISTINCT r.mint FROM token_role r JOIN member m ON m.wallet = r.wallet
        WHERE r.role IN ('dev','bundler')
     )
     SELECT tk.mint, tk.symbol, tk.created_at::text, tk.migrated_at::text,
            (SELECT MAX(price_sol)::double precision / NULLIF(MIN(price_sol)::double precision, 0)
               FROM trade WHERE mint = tk.mint) AS peak_multiple,
            COALESCE((SELECT SUM(CASE WHEN side='sell' THEN sol_amount ELSE -sol_amount END)
                        FROM trade t JOIN member m ON m.wallet = t.wallet
                       WHERE t.mint = tk.mint), 0)::text AS pnl
       FROM mints
       JOIN token tk ON tk.mint = mints.mint
      ORDER BY tk.created_at DESC LIMIT 300`,
    [clusterId],
  );
}

/**
 * Граф связей: ТОЛЬКО один кластер плюс соседи на расстоянии 1.
 * Весь граф рисовать нельзя — браузер умрёт, а смысла в этом нет:
 * инструмент нужен, чтобы за минуту увидеть склейку через сервисный адрес.
 */
export async function clusterGraph(clusterId: string) {
  const nodes = await query<{ wallet: string; role: string | null; in_cluster: boolean }>(
    `WITH member AS (SELECT wallet FROM cluster_member WHERE cluster_id = $1),
     neighbors AS (
       SELECT DISTINCT e.dst AS wallet FROM wallet_edge e JOIN member m ON m.wallet = e.src
       UNION
       SELECT DISTINCT e.src FROM wallet_edge e JOIN member m ON m.wallet = e.dst
     )
     SELECT w.wallet,
            (SELECT role FROM token_role r WHERE r.wallet = w.wallet LIMIT 1) AS role,
            EXISTS (SELECT 1 FROM member m WHERE m.wallet = w.wallet) AS in_cluster
       FROM (SELECT wallet FROM member UNION SELECT wallet FROM neighbors) w
      LIMIT 500`,
    [clusterId],
  );
  const wallets = nodes.map((n) => n.wallet);
  const edges = await query<{ src: string; dst: string; type: string; weight: number }>(
    `SELECT src, dst, type, weight FROM wallet_edge
      WHERE src = ANY($1) AND dst = ANY($1) LIMIT 3000`,
    [wallets],
  );
  return { nodes, edges };
}

/**
 * Разбор токена — самый важный экран (раздел 12.2). Он отвечает на вопрос
 * «почему мы потеряли на этой сделке»: видно, вошли ли мы поздно, вышли
 * ли после кластера, или фильтр пропустил заведомо плохой запуск.
 */
export async function tokenTimeline(mint: string) {
  const [token] = await query<{
    mint: string; symbol: string | null; created_at: string; creator: string;
    migrated_at: string | null; launchpad: string;
  }>(`SELECT mint, symbol, created_at::text, creator, migrated_at::text, launchpad
        FROM token WHERE mint = $1`, [mint]);

  const trades = await query<{
    block_time: string; price: string; side: string; wallet: string;
    sol_amount: string; cluster_id: string | null; role: string | null;
  }>(
    `SELECT t.block_time::text, t.price_sol::text AS price, t.side, t.wallet,
            t.sol_amount::text,
            (SELECT cluster_id FROM cluster_member m WHERE m.wallet = t.wallet LIMIT 1) AS cluster_id,
            (SELECT role FROM token_role r WHERE r.mint = t.mint AND r.wallet = t.wallet) AS role
       FROM trade t WHERE t.mint = $1
      ORDER BY t.block_time, t.slot LIMIT 5000`,
    [mint],
  );

  const positions = await query<{
    id: string; state: string; mode: string; entry_price: string | null; entry_sol: string;
    realized_pnl_sol: string; opened_at: string | null; closed_at: string | null; close_reason: string | null;
  }>(
    `SELECT id::text, state, mode, entry_price::text, entry_sol::text, realized_pnl_sol::text,
            opened_at::text, closed_at::text, close_reason
       FROM position WHERE mint = $1 ORDER BY id`,
    [mint],
  );

  const signals = await query<{
    detected_at: string; kind: string; cluster_id: string; acted: boolean;
    reject_reason: string | null; latency_ms: number;
  }>(
    `SELECT detected_at::text, kind, cluster_id, acted, reject_reason, latency_ms
       FROM signal WHERE mint = $1 ORDER BY detected_at`,
    [mint],
  );

  return { token, trades, positions, signals };
}

export async function recentSignals(limit = 200) {
  return query<{
    id: string; detected_at: string; kind: string; cluster_id: string; mint: string;
    acted: boolean; reject_reason: string | null; latency_ms: number;
    wallets_in_window: number; clusters_in_mint: number;
  }>(
    `SELECT id::text, detected_at::text, kind, cluster_id, mint, acted, reject_reason,
            latency_ms, wallets_in_window, clusters_in_mint
       FROM signal ORDER BY detected_at DESC LIMIT $1`,
    [limit],
  );
}

export async function positionsWithPnl() {
  const positions = await query<{
    id: string; mint: string; cluster_id: string | null; state: string; mode: string;
    entry_sol: string; realized_pnl_sol: string; opened_at: string | null;
    closed_at: string | null; close_reason: string | null;
  }>(
    `SELECT id::text, mint, cluster_id, state, mode, entry_sol::text,
            realized_pnl_sol::text, opened_at::text, closed_at::text, close_reason
       FROM position ORDER BY COALESCE(closed_at, opened_at) DESC NULLS LAST LIMIT 500`,
  );
  return positions;
}

// ---------------------------------------------------------------- данные

export interface DataOverview {
  tokens: number;
  trades: number;
  transfers: number;
  wallets: number;
  roles: number;
  clusters: number;
  scores: number;
  signals: number;
  positions: number;
  cursorSlot: number | null;
  gapsPending: number;
  firstTrade: string | null;
  lastTrade: string | null;
}

export async function dataOverview(): Promise<DataOverview> {
  const [row] = await query<Record<string, string | null>>(
    `SELECT
       (SELECT COUNT(*) FROM token)::text          AS tokens,
       (SELECT COUNT(*) FROM trade)::text          AS trades,
       (SELECT COUNT(*) FROM transfer)::text       AS transfers,
       (SELECT COUNT(*) FROM wallet)::text         AS wallets,
       (SELECT COUNT(*) FROM token_role)::text     AS roles,
       (SELECT COUNT(*) FROM cluster)::text        AS clusters,
       (SELECT COUNT(*) FROM cluster_score)::text  AS scores,
       (SELECT COUNT(*) FROM signal)::text         AS signals,
       (SELECT COUNT(*) FROM position)::text       AS positions,
       (SELECT MAX(last_slot)::text FROM indexer_cursor) AS cursor_slot,
       (SELECT COUNT(*) FROM slot_gap WHERE filled_at IS NULL)::text AS gaps,
       (SELECT MIN(block_time)::text FROM trade)   AS first_trade,
       (SELECT MAX(block_time)::text FROM trade)   AS last_trade`,
  );
  const n = (v: string | null | undefined): number => Number(v ?? 0);
  return {
    tokens: n(row?.tokens), trades: n(row?.trades), transfers: n(row?.transfers),
    wallets: n(row?.wallets), roles: n(row?.roles), clusters: n(row?.clusters),
    scores: n(row?.scores), signals: n(row?.signals), positions: n(row?.positions),
    cursorSlot: row?.cursor_slot ? Number(row.cursor_slot) : null,
    gapsPending: n(row?.gaps),
    firstTrade: row?.first_trade ?? null,
    lastTrade: row?.last_trade ?? null,
  };
}

export async function tradesByVenue() {
  return query<{ venue: string; n: string; sol: string }>(
    `SELECT venue, COUNT(*)::text AS n, COALESCE(SUM(sol_amount), 0)::text AS sol
       FROM trade GROUP BY venue ORDER BY COUNT(*) DESC`,
  );
}

export async function recentTokens(limit = 30) {
  return query<{
    mint: string; symbol: string | null; created_at: string; creator: string;
    launchpad: string; migrated_at: string | null; trades: string; roles: string;
  }>(
    `SELECT t.mint, t.symbol, t.created_at::text, t.creator, t.launchpad, t.migrated_at::text,
            (SELECT COUNT(*)::text FROM trade WHERE mint = t.mint) AS trades,
            (SELECT COUNT(*)::text FROM token_role WHERE mint = t.mint) AS roles
       FROM token t ORDER BY t.created_slot DESC LIMIT $1`,
    [limit],
  );
}

/**
 * Контрольная выборка для критерия этапа 1 (раздел 13 ТЗ): данные в БД
 * должны сходиться с Solscan на пятидесяти сделках. Берём именно
 * случайные, а не последние: последние легко оказаться однотипными.
 */
export async function sampleTrades(limit = 50) {
  return query<{
    signature: string; mint: string; wallet: string; side: string;
    sol_amount: string; token_amount: string; slot: string; block_time: string; venue: string;
  }>(
    // Случайные строки из последних пяти тысяч. TABLESAMPLE здесь не
    // годится: он работает постранично и на небольшой таблице отдаёт
    // либо всё, либо ничего. ORDER BY random() по всей таблице —
    // сканирование миллионов строк ради пятидесяти; окно ограничивает
    // цену, оставляя выборку достаточно разнородной.
    `SELECT signature, mint, wallet, side, sol_amount::text, token_amount::text,
            slot::text, block_time::text, venue
       FROM (SELECT * FROM trade ORDER BY block_time DESC LIMIT 5000) recent
      ORDER BY random()
      LIMIT $1`,
    [limit],
  );
}
