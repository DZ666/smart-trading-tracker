import { pool, query } from "@/lib/db";
import type { CreatedMint, ExtractedTransfer } from "./extract";
import type { NodeKind } from "./labels";

/** Идемпотентная запись найденных переводов в общий transfer. */
export async function saveTransfers(rows: ExtractedTransfer[]): Promise<number> {
  if (rows.length === 0) return 0;

  const client = await pool().connect();
  try {
    let written = 0;
    // Пачками: один большой multi-values упирается в лимит параметров.
    for (let i = 0; i < rows.length; i += 200) {
      const chunk = rows.slice(i, i + 200);
      const values: unknown[] = [];
      const tuples = chunk.map((r, j) => {
        const b = j * 7;
        values.push(r.signature, r.ixIndex, r.src, r.dst, r.amount.toString(), r.slot, r.blockTime);
        return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},'native',$${b + 5}::numeric,$${b + 6}::bigint,$${b + 7})`;
      });
      const res = await client.query(
        `INSERT INTO transfer (signature, ix_index, src, dst, mint, amount, slot, block_time)
         VALUES ${tuples.join(",")}
         ON CONFLICT (signature, ix_index) DO NOTHING`,
        values,
      );
      written += res.rowCount ?? 0;
    }
    return written;
  } finally {
    client.release();
  }
}

/**
 * Переводы по уже разобранным подписям — прямо из базы.
 *
 * Переводы между связанными адресами видны с обеих сторон, поэтому при
 * обходе второго кошелька половина его истории уже лежит в базе. Тянуть
 * её из сети заново — самая дешёвая экономия в этом обходе.
 *
 * Но пропустить такую подпись целиком нельзя: тогда её переводы не
 * попадут в граф, и повторный анализ того же адреса покажет пустую
 * схему. Поэтому здесь не «какие подписи известны», а сами переводы —
 * их место в обходе ровно то же, что у свежескачанных.
 *
 * Подпись без SOL-переводов в таблицу не попадает, поэтому такие будут
 * запрашиваться снова. Это осознанный размен: отдельный учёт разобранных
 * подписей ради них не стоит заведения ещё одной таблицы.
 */
export async function cachedTransfers(
  signatures: string[],
): Promise<Map<string, ExtractedTransfer[]>> {
  const out = new Map<string, ExtractedTransfer[]>();
  if (signatures.length === 0) return out;

  const rows = await query<{
    signature: string; ix_index: number; src: string; dst: string;
    amount: string; slot: string; block_time: Date;
  }>(
    `SELECT signature, ix_index, src, dst, amount::text, slot::text, block_time
       FROM transfer
      WHERE signature = ANY($1::text[]) AND mint = 'native'
      ORDER BY signature, ix_index`,
    [signatures],
  ).catch(() => []);

  for (const r of rows) {
    const list = out.get(r.signature) ?? [];
    list.push({
      signature: r.signature,
      ixIndex: r.ix_index,
      src: r.src,
      dst: r.dst,
      mint: "native",
      amount: BigInt(r.amount),
      slot: Number(r.slot),
      blockTime: r.block_time instanceof Date ? r.block_time : new Date(String(r.block_time)),
    });
    out.set(r.signature, list);
  }
  return out;
}

export interface RunParams {
  /**
   * quick — идти по главному руслу вглубь, беря на каждом адресе только
   * самых весомых контрагентов. Даёт скелет «откуда и куда» за десятки
   * запросов вместо тысяч.
   * full — обычный обход вширь: полная картина, но дорого.
   */
  mode: "quick" | "full";
  /** quick: сколько лучших контрагентов брать с каждого адреса. */
  branchTopK: number;
  /** quick: минимальная доля от оборота адреса, ниже которой ветка не интересна. */
  branchMinShare: number;
  maxDepth: number;
  hubThreshold: number;
  sigLimitPerAddress: number;
  maxAddresses: number;
  since: number | null;
  until: number | null;
  collapseTransit: boolean;
}

export interface RunProgress {
  processed: number;
  queued: number;
  transfers: number;
  written: number;
  depth: number;
  rpcCalls: number;
  /** Реальных HTTP-запросов: вызовы едут пачками, числа расходятся. */
  rpcRequests: number;
  /** Текущий темп, запросов в секунду. Падает при упоре в лимит. */
  rate: number;
  /** Сколько ещё отстаиваемся после лимита, мс. */
  coolingMs: number;
  /** Пропущено транзакций, уже лежащих в базе. */
  cached: number;
  /** Транзакций фактически разобрано и переводов в них до фильтра по адресу. */
  scanned: number;
  rawFound: number;
  /** Найдено запусков токенов прямо в ходе обхода. */
  mints: number;
  /** Чем обход занят прямо сейчас — иначе долгий шаг неотличим от зависания. */
  stage: string;
  skipped: number;
  skipReason: string | null;
  current: string | null;
}

export async function createRun(root: string, params: RunParams): Promise<string> {
  const rows = await query<{ id: string }>(
    `INSERT INTO link_run (root, status, params, progress)
     VALUES ($1, 'running', $2::jsonb, $3::jsonb) RETURNING id`,
    [
      root,
      JSON.stringify(params),
      JSON.stringify({ processed: 0, queued: 1, transfers: 0, written: 0, depth: 0, rpcCalls: 0, rpcRequests: 0, rate: 0, coolingMs: 0, cached: 0, scanned: 0, rawFound: 0, mints: 0, stage: "старт", skipped: 0, skipReason: null, current: root }),
    ],
  );
  return rows[0]!.id;
}

export async function updateProgress(runId: string, progress: RunProgress): Promise<void> {
  await query(`UPDATE link_run SET progress = $2::jsonb WHERE id = $1`, [runId, JSON.stringify(progress)]);
}

export async function finishRun(
  runId: string,
  status: "done" | "failed" | "cancelled",
  error?: string,
): Promise<void> {
  await query(`UPDATE link_run SET status = $2, error = $3, finished_at = now() WHERE id = $1`, [
    runId,
    status,
    error ?? null,
  ]);
}

export interface NodeSnapshot {
  address: string;
  depth: number;
  kind: NodeKind;
  label: string | null;
  degree: number;
  inLamports: bigint;
  outLamports: bigint;
  txCount: number;
  firstAt: Date | null;
  lastAt: Date | null;
  expanded: boolean;
  stopReason: string | null;
  score: unknown;
}

export interface EdgeSnapshot {
  src: string;
  dst: string;
  lamports: bigint;
  transfers: number;
  hops: number;
  via: string[];
  firstAt: Date | null;
  lastAt: Date | null;
  signatures: string[];
}

/**
 * Снимок пишется пачками, а не построчно.
 *
 * Раньше на каждый узел и каждое ребро уходил отдельный INSERT внутри
 * одной транзакции: на схеме в тысячу узлов это тысячи обращений к
 * базе, и всё это время занято соединение из пула. Пачками — один
 * запрос на сотню строк.
 */
export async function saveSnapshot(
  runId: string,
  nodes: NodeSnapshot[],
  edges: EdgeSnapshot[],
): Promise<void> {
  const client = await pool().connect();
  try {
    await client.query("BEGIN");

    const NODE_COLS = 14;
    for (let i = 0; i < nodes.length; i += 100) {
      const chunk = nodes.slice(i, i + 100);
      const values: unknown[] = [];
      const tuples = chunk.map((n, j) => {
        const b = j * NODE_COLS;
        values.push(
          runId, n.address, n.depth, n.kind, n.label, n.degree,
          n.inLamports.toString(), n.outLamports.toString(), n.txCount,
          n.firstAt, n.lastAt, n.expanded, n.stopReason, JSON.stringify(n.score ?? {}),
        );
        return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},`
          + `$${b + 7}::numeric,$${b + 8}::numeric,$${b + 9},$${b + 10},$${b + 11},`
          + `$${b + 12},$${b + 13},$${b + 14}::jsonb)`;
      });
      await client.query(
        `INSERT INTO link_node (run_id, address, depth, kind, label, degree, in_lamports,
                                out_lamports, tx_count, first_at, last_at, expanded,
                                stop_reason, score)
         VALUES ${tuples.join(",")}
         ON CONFLICT (run_id, address) DO UPDATE SET
           depth = LEAST(link_node.depth, EXCLUDED.depth),
           kind = EXCLUDED.kind, label = EXCLUDED.label, degree = EXCLUDED.degree,
           in_lamports = EXCLUDED.in_lamports, out_lamports = EXCLUDED.out_lamports,
           tx_count = EXCLUDED.tx_count, first_at = EXCLUDED.first_at,
           last_at = EXCLUDED.last_at, expanded = EXCLUDED.expanded,
           stop_reason = EXCLUDED.stop_reason, score = EXCLUDED.score`,
        values,
      );
    }

    const EDGE_COLS = 10;
    for (let i = 0; i < edges.length; i += 100) {
      const chunk = edges.slice(i, i + 100);
      const values: unknown[] = [];
      const tuples = chunk.map((e, j) => {
        const b = j * EDGE_COLS;
        values.push(
          runId, e.src, e.dst, e.lamports.toString(), e.transfers, e.hops,
          JSON.stringify(e.via), e.firstAt, e.lastAt,
          JSON.stringify(e.signatures.slice(0, 50)),
        );
        return `($${b + 1},$${b + 2},$${b + 3},$${b + 4}::numeric,$${b + 5},$${b + 6},`
          + `$${b + 7}::jsonb,$${b + 8},$${b + 9},$${b + 10}::jsonb)`;
      });
      await client.query(
        `INSERT INTO link_edge (run_id, src, dst, lamports, transfers, hops, via,
                                first_at, last_at, signatures)
         VALUES ${tuples.join(",")}
         ON CONFLICT (run_id, src, dst) DO UPDATE SET
           lamports = EXCLUDED.lamports, transfers = EXCLUDED.transfers,
           hops = EXCLUDED.hops, via = EXCLUDED.via, first_at = EXCLUDED.first_at,
           last_at = EXCLUDED.last_at, signatures = EXCLUDED.signatures`,
        values,
      );
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Найденные при обходе запуски токенов — в ту же таблицу, что пишет
 * индексер. Он видит только то, что происходит с момента его запуска,
 * а обход идёт по истории, поэтому именно здесь набирается прошлое.
 *
 * Конфликт по mint не перетираем: у индексера данные полнее, там есть
 * символ, имя и отметка о миграции.
 */
export async function saveCreatedMints(mints: readonly CreatedMint[]): Promise<number> {
  if (mints.length === 0) return 0;

  const client = await pool().connect();
  try {
    let written = 0;
    for (let i = 0; i < mints.length; i += 100) {
      const chunk = mints.slice(i, i + 100);
      const values: unknown[] = [];
      const tuples = chunk.map((m, j) => {
        const b = j * 5;
        values.push(m.mint, m.slot, m.blockTime, m.creator, m.launchpad);
        return `($${b + 1},$${b + 2}::bigint,$${b + 3},$${b + 4},$${b + 5})`;
      });
      const res = await client.query(
        `INSERT INTO token (mint, created_slot, created_at, creator, launchpad)
         VALUES ${tuples.join(",")}
         ON CONFLICT (mint) DO NOTHING`,
        values,
      );
      written += res.rowCount ?? 0;
    }
    return written;
  } finally {
    client.release();
  }
}

/** Снимок запуска обратно в память — чтобы обход можно было продолжить. */
export async function loadSnapshot(
  runId: string,
): Promise<{ nodes: NodeSnapshot[]; edges: EdgeSnapshot[] }> {
  const [nodeRows, edgeRows] = await Promise.all([
    query<{
      address: string; depth: number; kind: NodeKind; label: string | null; degree: number;
      in_lamports: string; out_lamports: string; tx_count: number;
      first_at: Date | null; last_at: Date | null; expanded: boolean; stop_reason: string | null;
    }>(
      `SELECT address, depth, kind, label, degree, in_lamports::text, out_lamports::text,
              tx_count, first_at, last_at, expanded, stop_reason
         FROM link_node WHERE run_id = $1`,
      [runId],
    ),
    query<{
      src: string; dst: string; lamports: string; transfers: number; hops: number;
      via: string[]; first_at: Date | null; last_at: Date | null; signatures: string[];
    }>(
      `SELECT src, dst, lamports::text, transfers, hops, via, first_at, last_at, signatures
         FROM link_edge WHERE run_id = $1`,
      [runId],
    ),
  ]);

  return {
    nodes: nodeRows.map((n) => ({
      address: n.address, depth: n.depth, kind: n.kind, label: n.label, degree: n.degree,
      inLamports: BigInt(n.in_lamports), outLamports: BigInt(n.out_lamports),
      txCount: n.tx_count, firstAt: n.first_at, lastAt: n.last_at,
      expanded: n.expanded, stopReason: n.stop_reason, score: {},
    })),
    edges: edgeRows.map((e) => ({
      src: e.src, dst: e.dst, lamports: BigInt(e.lamports), transfers: e.transfers,
      hops: e.hops, via: e.via, firstAt: e.first_at, lastAt: e.last_at,
      signatures: e.signatures,
    })),
  };
}

/** Снова помечаем запуск идущим: обход продолжается, а не начинается заново. */
export async function reopenRun(runId: string): Promise<void> {
  await query(
    `UPDATE link_run SET status = 'running', error = NULL, finished_at = NULL WHERE id = $1`,
    [runId],
  );
}

export async function runParams(runId: string): Promise<RunParams | null> {
  const rows = await query<{ params: RunParams; root: string }>(
    `SELECT params, root FROM link_run WHERE id = $1`, [runId],
  );
  return rows[0]?.params ?? null;
}

export async function runRoot(runId: string): Promise<string | null> {
  const rows = await query<{ root: string }>(`SELECT root FROM link_run WHERE id = $1`, [runId]);
  return rows[0]?.root ?? null;
}
