import { query } from "@/lib/db";
import type { EdgeSnapshot, NodeSnapshot } from "./store";

/**
 * Два отдельных числа, намеренно не сведённых в одно.
 *
 * Вероятность общего владельца отвечает на вопрос «это один человек?»,
 * перспективность — «стоит ли за ним следить?». Смешивать их нельзя:
 * уверенно связанный кластер лудоманов и одинокий кошелёк с историей
 * иксов получили бы одну и ту же среднюю оценку.
 *
 * Каждое число раскладывается на слагаемые. Одна цифра не даёт понять
 * причину оценки и поправить веса, а поправлять придётся.
 */

export interface ScoreTerm {
  id: string;
  label: string;
  value: number;
  weight: number;
  detail: string;
}

export interface ScoreBlock {
  total: number | null;
  terms: ScoreTerm[];
  /** Данных мало — показываем это вместо уверенных процентов. */
  insufficient: boolean;
  reason: string | null;
}

export interface NodeScore {
  address: string;
  ownership: ScoreBlock;
  promise: ScoreBlock;
}

const LAMPORTS = 1e9;
const CO_ENTRY_WINDOW_SEC = 300;

function combine(terms: ScoreTerm[]): number {
  // Слагаемые независимы и каждое само по себе неполно, поэтому
  // складываем вероятности «хотя бы один признак сработал», а не
  // среднее: два слабых признака вместе должны давать больше, чем
  // каждый по отдельности, но не больше единицы.
  let miss = 1;
  for (const t of terms) miss *= 1 - Math.min(1, Math.max(0, t.value)) * t.weight;
  return 1 - miss;
}

interface HistoryRow {
  wallet: string;
  launches: number;
  seen_runs: number;
  median_multiple: number | null;
  repeat_multiple: number;
}

/**
 * История адреса по уже существующим таблицам.
 *
 * Множитель выхода считается по самому кошельку: сколько SOL вернул
 * против того, сколько вложил в этот токен. Пиковая цена токена сюда не
 * годится — она показывает, что можно было забрать, а не что забрали.
 */
async function history(addresses: string[]): Promise<Map<string, HistoryRow>> {
  if (addresses.length === 0) return new Map();
  const rows = await query<HistoryRow>(
    `WITH per_token AS (
       SELECT t.wallet, t.mint,
              SUM(t.sol_amount) FILTER (WHERE t.side = 'buy')  AS spent,
              SUM(t.sol_amount) FILTER (WHERE t.side = 'sell') AS got
       FROM trade t
       WHERE t.wallet = ANY($1::text[])
       GROUP BY 1, 2
     ), multiples AS (
       SELECT wallet, mint, (got / NULLIF(spent, 0))::double precision AS mult
       FROM per_token WHERE spent > 0 AND got IS NOT NULL
     ), agg AS (
       SELECT r.wallet,
              COUNT(DISTINCT r.mint)::int AS launches,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY m.mult) AS median_multiple,
              COUNT(DISTINCT m.mint) FILTER (WHERE m.mult >= 5)::int AS repeat_multiple
       FROM token_role r
       LEFT JOIN multiples m ON m.wallet = r.wallet AND m.mint = r.mint
       WHERE r.wallet = ANY($1::text[])
       GROUP BY r.wallet
     ), runs AS (
       SELECT address AS wallet, COUNT(DISTINCT run_id)::int AS seen_runs
       FROM link_node WHERE address = ANY($1::text[]) GROUP BY address
     )
     SELECT COALESCE(a.wallet, r.wallet) AS wallet,
            COALESCE(a.launches, 0)        AS launches,
            COALESCE(r.seen_runs, 0)       AS seen_runs,
            a.median_multiple,
            COALESCE(a.repeat_multiple, 0) AS repeat_multiple
     FROM agg a FULL OUTER JOIN runs r ON r.wallet = a.wallet`,
    [addresses],
  ).catch(() => [] as HistoryRow[]);
  return new Map(rows.map((r) => [r.wallet, r]));
}

/** Одинаковые суммы пополнения свежих адресов — «почерк». */
function fingerprint(edges: EdgeSnapshot[], address: string): ScoreTerm {
  const outs = edges.filter((e) => e.src === address).map((e) => Number(e.lamports));
  if (outs.length < 2) {
    return { id: "fingerprint", label: "одинаковые суммы пополнений", value: 0, weight: 0.25, detail: "меньше двух исходящих" };
  }
  const buckets = new Map<number, number>();
  for (const v of outs) {
    const rounded = Math.round(v / 1e7) * 1e7; // 0.01 SOL
    buckets.set(rounded, (buckets.get(rounded) ?? 0) + 1);
  }
  const best = [...buckets.entries()].sort((a, b) => b[1] - a[1])[0]!;
  const share = best[1] / outs.length;
  const value = best[1] >= 2 ? share : 0;
  return {
    id: "fingerprint",
    label: "одинаковые суммы пополнений",
    value,
    weight: 0.25,
    detail: best[1] >= 2
      ? `${best[1]} из ${outs.length} по ≈${(best[0] / LAMPORTS).toFixed(3)} SOL`
      : "повторов нет",
  };
}

/** Сведение средств обратно на один адрес — общий сток. */
function sink(edges: EdgeSnapshot[], address: string): ScoreTerm {
  const outs = edges.filter((e) => e.src === address);
  if (outs.length === 0) {
    return { id: "sink", label: "общий сток", value: 0, weight: 0.3, detail: "исходящих нет" };
  }
  const byDst = new Map<string, number>();
  for (const e of outs) byDst.set(e.dst, (byDst.get(e.dst) ?? 0) + Number(e.lamports));
  const total = [...byDst.values()].reduce((a, b) => a + b, 0);
  const top = [...byDst.entries()].sort((a, b) => b[1] - a[1])[0]!;
  const share = total > 0 ? top[1] / total : 0;
  return {
    id: "sink",
    label: "общий сток",
    value: byDst.size > 1 && share > 0.6 ? share : 0,
    weight: 0.3,
    detail: byDst.size > 1
      ? `${(share * 100).toFixed(0)}% исходящих на один адрес`
      : "единственный получатель — не признак",
  };
}

export async function scoreNodes(
  nodes: NodeSnapshot[],
  edges: EdgeSnapshot[],
  root: string,
): Promise<Map<string, NodeScore>> {
  const wallets = nodes.filter((n) => n.kind === "wallet" || n.kind === "hub").map((n) => n.address);
  const hist = await history(wallets);
  const out = new Map<string, NodeScore>();

  for (const node of nodes) {
    const h = hist.get(node.address);

    // --- вероятность общего владельца ---
    const direct = edges.find((e) => e.dst === node.address && e.src === root)
      ?? edges.find((e) => e.src === node.address && e.dst === root);
    const seenBefore = (h?.seen_runs ?? 0) > 1;

    const ownershipTerms: ScoreTerm[] = [
      {
        id: "direct_funding",
        label: "прямое пополнение от стартового адреса",
        value: direct ? 1 : 0,
        weight: 0.45,
        detail: direct
          ? `${(Number(direct.lamports) / LAMPORTS).toFixed(3)} SOL, ${direct.transfers} перевод(ов)`
          : "прямого перевода нет",
      },
      {
        id: "seen_before",
        label: "засветился в других запусках",
        value: seenBefore ? 1 : 0,
        weight: 0.2,
        detail: seenBefore ? `запусков: ${h?.seen_runs}` : "впервые",
      },
      fingerprint(edges, node.address),
      sink(edges, node.address),
    ];

    const ownershipData = ownershipTerms.filter((t) => t.value > 0).length;
    const ownership: ScoreBlock = {
      total: node.address === root ? 1 : combine(ownershipTerms),
      terms: ownershipTerms,
      insufficient: node.address !== root && ownershipData === 0,
      reason: node.address !== root && ownershipData === 0 ? "ни один признак связи не сработал" : null,
    };

    // --- перспективность ---
    const launches = h?.launches ?? 0;
    const median = h?.median_multiple === null || h?.median_multiple === undefined ? 0 : Number(h.median_multiple);
    const repeats = h?.repeat_multiple ?? 0;

    const promiseTerms: ScoreTerm[] = [
      {
        id: "launches",
        label: "число запусков в истории",
        value: Math.min(1, launches / 10),
        weight: 0.3,
        detail: `${launches}`,
      },
      {
        id: "multiple",
        label: "медианный множитель выхода",
        value: Math.min(1, median / 20),
        weight: 0.3,
        detail: median > 0 ? `×${median.toFixed(1)}` : "нет данных о выходах",
      },
      {
        id: "repeatability",
        label: "повторяемость (запусков с ×5 и выше)",
        value: launches > 0 ? Math.min(1, repeats / Math.max(3, launches)) : 0,
        weight: 0.4,
        detail: launches > 0 ? `${repeats} из ${launches}` : "нет запусков",
      },
    ];

    // Разовый икс-сто не считается: без двух запусков в истории
    // говорить о перспективности нечего.
    const insufficient = launches < 2;
    const promise: ScoreBlock = {
      total: insufficient ? null : combine(promiseTerms),
      terms: promiseTerms,
      insufficient,
      reason: insufficient
        ? launches === 0
          ? "адрес не встречается в истории запусков"
          : "один запуск в истории — недостаточно данных"
        : null,
    };

    out.set(node.address, { address: node.address, ownership, promise });
  }

  return out;
}

/**
 * Повторный совместный вход в разные токены в пределах короткого окна.
 * Считается отдельным запросом по всему набору адресов сразу — попарно
 * это O(n²) обращений к базе.
 */
export async function coEntryPairs(addresses: string[]): Promise<Map<string, number>> {
  if (addresses.length < 2) return new Map();
  const rows = await query<{ a: string; b: string; tokens: number }>(
    `SELECT LEAST(r1.wallet, r2.wallet) AS a, GREATEST(r1.wallet, r2.wallet) AS b,
            COUNT(DISTINCT r1.mint)::int AS tokens
     FROM token_role r1
     JOIN token_role r2 ON r2.mint = r1.mint AND r2.wallet <> r1.wallet
     WHERE r1.wallet = ANY($1::text[]) AND r2.wallet = ANY($1::text[])
       AND ABS(r1.entry_slot - r2.entry_slot) <= $2
     GROUP BY 1, 2 HAVING COUNT(DISTINCT r1.mint) >= 2`,
    [addresses, Math.round(CO_ENTRY_WINDOW_SEC / 0.4)],
  ).catch(() => [] as { a: string; b: string; tokens: number }[]);
  return new Map(rows.map((r) => [`${r.a}>${r.b}`, r.tokens]));
}
