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

// --------------------------------------------------------------- потоки

export interface FlowNode {
  address: string;
  role: string | null;
  cluster_id: string | null;
  label: string | null;
  is_excluded: boolean;
  /** сколько SOL пришло и ушло — размер узла */
  in_sol: string;
  out_sol: string;
}

export interface FlowEdge {
  src: string;
  dst: string;
  sol: string;
  transfers: number;
  first_at: string;
  last_at: string;
}

/**
 * Движение SOL вокруг кластера: кто его финансировал, как деньги
 * расходились между кошельками команды и куда уходили дальше.
 *
 * Берём только нативные переводы: именно они показывают подготовку к
 * запуску — пополнение свежего кошелька перед созданием токена. Токен-
 * трансферы это другой сюжет (вывод supply), он живёт на разборе токена.
 */
export async function clusterMoneyFlows(clusterId: string, limit = 400) {
  const edges = await query<FlowEdge>(
    // Два индексных обхода вместо одного условия с OR. OR по src и dst
    // не даёт планировщику взять ни transfer_src_dst_idx, ни
    // transfer_dst_idx, и запрос вырождается в полное сканирование
    // таблицы переводов — на сотнях тысяч строк это десятки-сотни
    // миллисекунд, растущих линейно. UNION (не ALL) схлопывает перевод,
    // у которого оба конца внутри кластера: ключ строки — (signature,
    // ix_index), поэтому дубль снимается точно.
    `WITH member AS (SELECT wallet FROM cluster_member WHERE cluster_id = $1),
     rel AS (
       SELECT t.signature, t.ix_index, t.src, t.dst, t.amount, t.block_time
         FROM transfer t JOIN member ON member.wallet = t.src
        WHERE t.mint = 'native'
       UNION
       SELECT t.signature, t.ix_index, t.src, t.dst, t.amount, t.block_time
         FROM transfer t JOIN member ON member.wallet = t.dst
        WHERE t.mint = 'native'
     )
     SELECT src, dst,
            SUM(amount)::text       AS sol,
            COUNT(*)::int           AS transfers,
            MIN(block_time)::text   AS first_at,
            MAX(block_time)::text   AS last_at
       FROM rel
      GROUP BY src, dst
      HAVING SUM(amount) > 0
      ORDER BY SUM(amount) DESC
      LIMIT $2`,
    [clusterId, limit],
  );

  const addresses = [...new Set(edges.flatMap((e) => [e.src, e.dst]))];
  const nodes = addresses.length
    ? await query<FlowNode>(
        `SELECT a.address,
                (SELECT role FROM token_role r WHERE r.wallet = a.address
                  ORDER BY CASE role WHEN 'dev' THEN 0 WHEN 'bundler' THEN 1
                                     WHEN 'sniper' THEN 2 ELSE 3 END LIMIT 1) AS role,
                (SELECT cluster_id FROM cluster_member m WHERE m.wallet = a.address LIMIT 1) AS cluster_id,
                w.label,
                COALESCE(w.is_excluded, false) AS is_excluded,
                COALESCE((SELECT SUM(amount) FROM transfer WHERE dst = a.address AND mint = 'native'), 0)::text AS in_sol,
                COALESCE((SELECT SUM(amount) FROM transfer WHERE src = a.address AND mint = 'native'), 0)::text AS out_sol
           FROM unnest($1::text[]) AS a(address)
           LEFT JOIN wallet w ON w.address = a.address`,
        [addresses],
      )
    : [];

  return { nodes, edges };
}

/** Конкретные транзакции за выбранным ребром — «через какие транзакции». */
export async function flowTransactions(src: string, dst: string, limit = 100) {
  return query<{
    signature: string; amount: string; slot: string; block_time: string; mint: string;
  }>(
    `SELECT signature, amount::text, slot::text, block_time::text, mint
       FROM transfer
      WHERE src = $1 AND dst = $2 AND mint = 'native'
      ORDER BY block_time DESC
      LIMIT $3`,
    [src, dst, limit],
  );
}

/**
 * Сводка по кластеру для Sankey: откуда деньги пришли, сколько осталось
 * внутри команды, куда ушли. Три колонки — источники, команда, получатели.
 */
export async function clusterFlowSummary(clusterId: string) {
  const [row] = await query<{
    inflow: string; outflow: string; internal: string;
    sources: number; destinations: number; members: number;
  }>(
    // OR заменён на два индексных обхода — см. комментарий выше.
    `WITH member AS (SELECT wallet FROM cluster_member WHERE cluster_id = $1),
     rel AS (
       SELECT t.signature, t.ix_index, t.src, t.dst, t.amount
         FROM transfer t JOIN member ON member.wallet = t.src
        WHERE t.mint = 'native'
       UNION
       SELECT t.signature, t.ix_index, t.src, t.dst, t.amount
         FROM transfer t JOIN member ON member.wallet = t.dst
        WHERE t.mint = 'native'
     ),
     flows AS (
       SELECT src, dst, amount,
              src IN (SELECT wallet FROM member) AS from_member,
              dst IN (SELECT wallet FROM member) AS to_member
         FROM rel
     )
     SELECT COALESCE(SUM(amount) FILTER (WHERE to_member AND NOT from_member), 0)::text AS inflow,
            COALESCE(SUM(amount) FILTER (WHERE from_member AND NOT to_member), 0)::text AS outflow,
            COALESCE(SUM(amount) FILTER (WHERE from_member AND to_member), 0)::text     AS internal,
            COUNT(DISTINCT src) FILTER (WHERE NOT from_member)::int                     AS sources,
            COUNT(DISTINCT dst) FILTER (WHERE NOT to_member)::int                       AS destinations,
            (SELECT COUNT(*) FROM member)::int                                          AS members
       FROM flows`,
    [clusterId],
  );
  return row ?? {
    inflow: "0", outflow: "0", internal: "0", sources: 0, destinations: 0, members: 0,
  };
}

/** Кластеры, по которым вообще есть что показывать в потоках. */
export async function clustersWithFlows(limit = 60) {
  return query<{ cluster_id: string; member_count: number; transfers: string; sol: string; rank: number | null }>(
    // Читаем готовую сводку, а не считаем её здесь. Прежний запрос
    // агрегировал всю таблицу переводов по всем кластерам ради
    // шестидесяти строк: четыре секунды на 80 тысячах кластеров, и
    // время росло линейно с обеими таблицами. Сводку пересчитывает
    // кластеризация (pnpm jobs:daily) — там её место, как у досье.
    `WITH latest AS (SELECT MAX(computed_at) AS at FROM cluster_score)
     SELECT f.cluster_id, c.member_count,
            f.transfers::text AS transfers,
            f.sol::text       AS sol,
            s.rank
       FROM cluster_flow f
       JOIN cluster c ON c.id = f.cluster_id
       CROSS JOIN latest
       LEFT JOIN cluster_score s ON s.cluster_id = f.cluster_id AND s.computed_at = latest.at
      ORDER BY f.sol DESC
      LIMIT $1`,
    [limit],
  );
}
