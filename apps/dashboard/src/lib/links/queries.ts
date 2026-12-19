import { query } from "@/lib/db";

export interface RunRow {
  id: string;
  root: string;
  title: string | null;
  status: "running" | "done" | "failed" | "cancelled";
  params: Record<string, unknown>;
  progress: Record<string, unknown>;
  error: string | null;
  saved: boolean;
  created_at: string;
  finished_at: string | null;
  nodes: number;
  edges: number;
}

export const listRuns = (): Promise<RunRow[]> =>
  query<RunRow>(
    `SELECT r.*,
            (SELECT COUNT(*)::int FROM link_node n WHERE n.run_id = r.id) AS nodes,
            (SELECT COUNT(*)::int FROM link_edge e WHERE e.run_id = r.id) AS edges
     FROM link_run r ORDER BY r.created_at DESC LIMIT 50`,
  );

export const getRun = async (id: string): Promise<RunRow | null> => {
  const rows = await query<RunRow>(
    `SELECT r.*,
            (SELECT COUNT(*)::int FROM link_node n WHERE n.run_id = r.id) AS nodes,
            (SELECT COUNT(*)::int FROM link_edge e WHERE e.run_id = r.id) AS edges
     FROM link_run r WHERE r.id = $1`,
    [id],
  );
  return rows[0] ?? null;
};

export interface NodeRow {
  address: string;
  depth: number;
  kind: "wallet" | "cex" | "service" | "hub" | "mixer";
  label: string | null;
  degree: number;
  in_lamports: string;
  out_lamports: string;
  tx_count: number;
  first_at: string | null;
  last_at: string | null;
  expanded: boolean;
  stop_reason: string | null;
  watched: boolean;
}

export const runNodes = (runId: string): Promise<NodeRow[]> =>
  query<NodeRow>(
    `SELECT n.address, n.depth, n.kind, n.label, n.degree,
            n.in_lamports::text, n.out_lamports::text, n.tx_count,
            n.first_at, n.last_at, n.expanded, n.stop_reason,
            (w.address IS NOT NULL) AS watched
     FROM link_node n
     LEFT JOIN link_watch w ON w.address = n.address
     WHERE n.run_id = $1
     ORDER BY n.depth, n.address`,
    [runId],
  );

export interface EdgeRow {
  src: string;
  dst: string;
  lamports: string;
  transfers: number;
  hops: number;
  via: string[];
  first_at: string | null;
  last_at: string | null;
  signatures: string[];
}

export const runEdges = (runId: string): Promise<EdgeRow[]> =>
  query<EdgeRow>(
    `SELECT src, dst, lamports::text, transfers, hops, via, first_at, last_at, signatures
     FROM link_edge WHERE run_id = $1 ORDER BY lamports DESC`,
    [runId],
  );

export interface TransferRow {
  signature: string;
  ix_index: number;
  src: string;
  dst: string;
  amount: string;
  slot: string;
  block_time: string;
}

/** Конкретные транзакции за ребром — открывается по клику на стрелку. */
export const edgeTransfers = (src: string, dst: string): Promise<TransferRow[]> =>
  query<TransferRow>(
    `SELECT signature, ix_index, src, dst, amount::text, slot::text, block_time
     FROM transfer WHERE src = $1 AND dst = $2 AND mint = 'native'
     ORDER BY block_time DESC LIMIT 200`,
    [src, dst],
  );

export interface WatchRow {
  address: string;
  label: string | null;
  note: string | null;
  run_id: string | null;
  added_at: string;
  balance_lamports: string | null;
  base_lamports: string | null;
  last_out_at: string | null;
  last_out_to: string | null;
  last_out_lamports: string | null;
  checked_at: string | null;
  moved: boolean;
}

/** Сначала те, где деньги ушли: ради этого вотчлист и существует. */
export const listWatch = (): Promise<WatchRow[]> =>
  query<WatchRow>(
    `SELECT address, label, note, run_id, added_at::text,
            balance_lamports::text, base_lamports::text,
            last_out_at::text, last_out_to, last_out_lamports::text,
            checked_at::text, moved
       FROM link_watch
      ORDER BY moved DESC, last_out_at DESC NULLS LAST, added_at DESC
      LIMIT 200`,
  );

export const addWatch = (address: string, label: string | null, runId: string | null): Promise<unknown> =>
  query(
    `INSERT INTO link_watch (address, label, run_id) VALUES ($1, $2, $3)
     ON CONFLICT (address) DO UPDATE SET label = COALESCE(EXCLUDED.label, link_watch.label)`,
    [address, label, runId],
  );

export const removeWatch = (address: string): Promise<unknown> =>
  query(`DELETE FROM link_watch WHERE address = $1`, [address]);

export interface CreatedToken {
  mint: string;
  symbol: string | null;
  name: string | null;
  launchpad: string;
  created_at: string;
  migrated_at: string | null;
}

export interface CreatorInfo {
  address: string;
  tokens: number;
  migrated: number;
  first_at: string | null;
  last_at: string | null;
  recent: CreatedToken[];
}

/**
 * Кто из адресов графа создавал токены.
 *
 * Данные берутся из таблицы token, которую наполняет индексер, — то
 * есть покрыт только тот период, что он успел проиндексировать. Пустой
 * ответ означает «в нашем индексе таких запусков нет», а не «кошелёк
 * ничего не создавал»; путать эти два случая нельзя.
 *
 * Создатель токена — самый ценный узел в схеме: именно вокруг него
 * собирается команда, и именно его историю запусков имеет смысл
 * смотреть дальше.
 */
export async function tokenCreators(addresses: string[]): Promise<Map<string, CreatorInfo>> {
  if (addresses.length === 0) return new Map();

  const rows = await query<{
    creator: string; tokens: number; migrated: number;
    first_at: string | null; last_at: string | null; recent: CreatedToken[];
  }>(
    `SELECT creator,
            COUNT(*)::int                                        AS tokens,
            COUNT(*) FILTER (WHERE migrated_at IS NOT NULL)::int AS migrated,
            MIN(created_at)                                      AS first_at,
            MAX(created_at)                                      AS last_at,
            jsonb_agg(
              jsonb_build_object(
                'mint', mint, 'symbol', symbol, 'name', name,
                'launchpad', launchpad, 'created_at', created_at, 'migrated_at', migrated_at
              ) ORDER BY created_at DESC
            )                                                    AS recent
       FROM token
      WHERE creator = ANY($1::text[])
      GROUP BY creator`,
    [addresses],
  ).catch(() => [] as never[]);

  return new Map(
    rows.map((r) => [
      r.creator,
      { ...r, address: r.creator, recent: (r.recent ?? []).slice(0, 8) },
    ]),
  );
}

export interface HoldingsRow {
  address: string;
  sol_lamports: string;
  mint_count: number;
  items: { mint: string; amount: string; decimals: number }[];
  checked_at: string;
}

export const holdingsFor = (addresses: string[]): Promise<HoldingsRow[]> =>
  addresses.length === 0
    ? Promise.resolve([])
    : query<HoldingsRow>(
        `SELECT address, sol_lamports::text, mint_count, items, checked_at
           FROM wallet_holdings WHERE address = ANY($1::text[])`,
        [addresses],
      ).catch(() => []);

export async function saveHoldings(
  rows: readonly { address: string; lamports: bigint; holdings: { mint: string; amount: string; decimals: number }[] }[],
): Promise<void> {
  for (const r of rows) {
    await query(
      `INSERT INTO wallet_holdings (address, sol_lamports, mint_count, items, checked_at)
       VALUES ($1, $2::numeric, $3, $4::jsonb, now())
       ON CONFLICT (address) DO UPDATE SET
         sol_lamports = EXCLUDED.sol_lamports,
         mint_count   = EXCLUDED.mint_count,
         items        = EXCLUDED.items,
         checked_at   = now()`,
      [r.address, r.lamports.toString(), r.holdings.length, JSON.stringify(r.holdings)],
    ).catch(() => undefined);
  }
}

export interface SeenRow {
  address: string;
  seen_count: number;
  first_at: string;
  last_at: string;
}

export const seenFor = (addresses: string[]): Promise<SeenRow[]> =>
  addresses.length === 0
    ? Promise.resolve([])
    : query<SeenRow>(
        `SELECT address, seen_count, first_at, last_at
           FROM link_seen WHERE address = ANY($1::text[])`,
        [addresses],
      ).catch(() => []);

/** Отмечает адрес просмотренным; повторный просмотр наращивает счётчик. */
export const markSeen = (address: string): Promise<unknown> =>
  query(
    `INSERT INTO link_seen (address) VALUES ($1)
     ON CONFLICT (address) DO UPDATE SET
       seen_count = link_seen.seen_count + 1,
       last_at = now()`,
    [address],
  ).catch(() => undefined);

export const forgetSeen = (address: string): Promise<unknown> =>
  query(`DELETE FROM link_seen WHERE address = $1`, [address]).catch(() => undefined);
