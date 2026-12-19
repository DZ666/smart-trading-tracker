import type { LinkEdge, LinkNode } from "@/components/link-graph";
import { classifyAddress } from "./labels";

/**
 * Карта ценных кошельков: только они и связи между ними.
 *
 * Обычная схема отвечает на вопрос «как шли деньги», и прослойки в ней
 * — полноправные узлы. Но когда нужен ответ «кто здесь держатель и как
 * они между собой связаны», прослойки только мешают: их десятки на
 * каждую пару, и за ними не видно самой связи.
 *
 * Здесь граф сжимается транзитивно: между двумя ценными адресами
 * рисуется одна связь, а число прослоек между ними становится подписью.
 * Путь при этом сохраняется целиком — его можно развернуть обратно.
 */

export interface ValuableOptions {
  /** Остаток SOL, с которого кошелёк считается крупным. */
  richLamports: number;
  /** Остаток для держателя токенов — ниже, токены уже делают его ценным. */
  holderLamports: number;
  /** Потолок остатка: выше него это биржа или протокол, не команда. */
  whaleCeilingLamports?: number;
  holdings: Record<string, { mint_count: number; sol_lamports: string }>;
  creators: Record<string, { tokens: number }>;
}

/** Ценен ли адрес: крупный остаток, токены на балансе или запуски. */
export function isValuable(address: string, opts: ValuableOptions): boolean {
  // Биржи и сервисы всегда «богаты» и всегда держат токены — это их
  // работа, а не признак команды. Из ценных исключаем целиком.
  if (classifyAddress(address).kind !== "wallet") return false;

  const h = opts.holdings[address];
  const sol = h ? Number(h.sol_lamports) : 0;
  const mints = h?.mint_count ?? 0;

  // Кошелёк с десятками тысяч SOL — это горячий кошелёк биржи или
  // казна протокола, даже если его нет в справочнике.
  const ceiling = opts.whaleCeilingLamports ?? 50_000 * 1e9;
  if (sol >= ceiling) return false;

  if (sol >= opts.richLamports) return true;
  if (mints > 0 && sol >= opts.holderLamports) return true;
  if ((opts.creators[address]?.tokens ?? 0) > 0) return true;
  return false;
}

/**
 * Сжимает граф до ценных узлов.
 *
 * От каждого ценного адреса идём вперёд по переводам, пока не упрёмся в
 * другой ценный. Промежуточные адреса в результат не попадают, но
 * остаются в `via` — оттуда и берётся число прослоек.
 *
 * Сумма связи берётся как самая узкая на пути: через цепочку не могло
 * пройти больше, чем пропустил её самый тонкий участок.
 */
export function condenseToValuable(
  root: string,
  nodes: LinkNode[],
  edges: LinkEdge[],
  keep: Set<string>,
): { nodes: LinkNode[]; edges: LinkEdge[] } {
  const outgoing = new Map<string, LinkEdge[]>();
  for (const e of edges) {
    if (!outgoing.has(e.src)) outgoing.set(e.src, []);
    outgoing.get(e.src)!.push(e);
  }

  const MAX_HOPS = 6;
  const result = new Map<string, LinkEdge>();

  for (const start of keep) {
    // Поиск в ширину от ценного узла. Через другие ценные не ходим:
    // связь A→C через ценный B — это две связи, а не одна.
    const queue: { at: string; via: string[]; min: bigint; first: string | null; last: string | null; transfers: number }[] = [
      { at: start, via: [], min: -1n, first: null, last: null, transfers: 0 },
    ];
    const seen = new Set<string>([start]);

    while (queue.length > 0) {
      const step = queue.shift()!;
      for (const e of outgoing.get(step.at) ?? []) {
        if (seen.has(e.dst)) continue;

        const amount = BigInt(e.lamports);
        const min = step.min < 0n ? amount : (amount < step.min ? amount : step.min);
        const first = step.first ?? e.first_at;
        const last = e.last_at ?? step.last;
        const transfers = step.transfers + e.transfers;

        if (keep.has(e.dst)) {
          const id = `${start}>${e.dst}`;
          const prev = result.get(id);
          if (!prev || prev.via.length > step.via.length) {
            result.set(id, {
              src: start,
              dst: e.dst,
              lamports: min.toString(),
              transfers,
              // hops — число участков пути; прослоек ровно на одну меньше.
              hops: step.via.length + 1,
              via: [...step.via],
              first_at: first,
              last_at: last,
            });
          }
          continue;
        }

        if (step.via.length + 1 >= MAX_HOPS) continue;
        seen.add(e.dst);
        queue.push({ at: e.dst, via: [...step.via, e.dst], min, first, last, transfers });
      }
    }
  }

  const byAddr = new Map(nodes.map((n) => [n.address, n]));
  return {
    nodes: [...keep].map(
      (a) =>
        byAddr.get(a) ?? {
          address: a, depth: 0, kind: "wallet", label: null, degree: 0,
          in_lamports: "0", out_lamports: "0", tx_count: 0,
          expanded: false, stop_reason: null, watched: false,
        },
    ),
    edges: [...result.values()],
  };
}
