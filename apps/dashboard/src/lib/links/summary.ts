import type { LinkEdge, LinkNode } from "@/components/link-graph";

/**
 * Сведение схемы к ответу на вопрос «откуда и куда в итоге ушли деньги».
 *
 * Граф показывает все связи сразу, и на нём видно структуру, но не
 * вывод. Вывод — это несколько чисел: куда в конце концов стекаются
 * средства, какая доля прошла через главный маршрут и где обход
 * остановился, не дойдя до конца. Всё это считается по уже полученному
 * снимку, без обращения к сети.
 *
 * Отдельно выделяются узлы, которые не раскрыты: без них «конечный
 * получатель» — ложный вывод. Кошелёк выглядит конечной точкой ровно
 * потому, что обход до него не добрался, а не потому, что деньги там
 * остановились.
 */

export interface Terminal {
  address: string;
  node: LinkNode | null;
  /** Сколько пришло на этот адрес внутри схемы. */
  lamports: bigint;
  /** Доля от всего, что дошло до конечных точек. */
  share: number;
  /** Из скольких разных адресов сюда приходили деньги. */
  sources: number;
  /** Обход сюда не дошёл — «конечность» может быть мнимой. */
  unresolved: boolean;
  reason: string | null;
}

export interface RouteStep {
  from: string;
  to: string;
  lamports: bigint;
  transfers: number;
  hops: number;
  at: string | null;
}

export interface Summary {
  /** Куда деньги стекаются, по убыванию суммы. */
  terminals: Terminal[];
  /** Главный маршрут от стартового адреса: по самому весомому ребру. */
  route: RouteStep[];
  /** Сколько узлов осталось нераскрытыми и почему. */
  unresolvedCount: number;
  stopReasons: { reason: string; count: number }[];
  /** Доля, ушедшая в единственную самую крупную конечную точку. */
  concentration: number;
  totalOut: bigint;
}

const sum = (xs: bigint[]): bigint => xs.reduce((a, b) => a + b, 0n);

export function summarize(root: string, nodes: LinkNode[], edges: LinkEdge[]): Summary {
  const byAddr = new Map(nodes.map((n) => [n.address, n]));
  const outgoing = new Map<string, LinkEdge[]>();
  const incoming = new Map<string, LinkEdge[]>();
  for (const e of edges) {
    if (!outgoing.has(e.src)) outgoing.set(e.src, []);
    if (!incoming.has(e.dst)) incoming.set(e.dst, []);
    outgoing.get(e.src)!.push(e);
    incoming.get(e.dst)!.push(e);
  }

  // --- конечные точки ---
  //
  // Конечная точка — узел, из которого внутри схемы деньги дальше не
  // уходят. Биржа и миксер конечны по существу; обычный кошелёк без
  // исходящих — либо действительно конечный, либо просто не раскрытый.
  const terminals: Terminal[] = [];
  for (const node of nodes) {
    if (node.address === root) continue;
    const outs = outgoing.get(node.address) ?? [];
    const ins = incoming.get(node.address) ?? [];
    if (ins.length === 0) continue;
    if (outs.length > 0) continue;

    const byEssence = node.kind === "cex" || node.kind === "mixer";
    terminals.push({
      address: node.address,
      node,
      lamports: sum(ins.map((e) => BigInt(e.lamports))),
      share: 0,
      sources: new Set(ins.map((e) => e.src)).size,
      unresolved: !byEssence && !node.expanded,
      reason: byEssence ? null : node.stop_reason,
    });
  }

  const totalOut = sum(terminals.map((t) => t.lamports));
  for (const t of terminals) {
    t.share = totalOut > 0n ? Number((t.lamports * 10000n) / totalOut) / 10000 : 0;
  }
  terminals.sort((a, b) => (a.lamports < b.lamports ? 1 : a.lamports > b.lamports ? -1 : 0));

  // --- главный маршрут ---
  //
  // Жадно идём по самому весомому исходящему ребру. Это не «весь путь
  // денег», а основная ветка: она отвечает на вопрос, куда ушла
  // основная масса, не требуя разбирать весь граф глазами.
  const route: RouteStep[] = [];
  const seen = new Set([root]);
  let current = root;
  for (let i = 0; i < 64; i++) {
    const outs = (outgoing.get(current) ?? []).filter((e) => !seen.has(e.dst));
    if (outs.length === 0) break;
    const best = outs.reduce((a, b) => (BigInt(b.lamports) > BigInt(a.lamports) ? b : a));
    route.push({
      from: best.src,
      to: best.dst,
      lamports: BigInt(best.lamports),
      transfers: best.transfers,
      hops: best.hops,
      at: best.first_at,
    });
    seen.add(best.dst);
    current = best.dst;
  }

  // --- где обход не закончен ---
  const reasons = new Map<string, number>();
  let unresolvedCount = 0;
  for (const node of nodes) {
    if (node.expanded || node.address === root) continue;
    if (node.kind === "cex" || node.kind === "mixer" || node.kind === "service") continue;
    unresolvedCount++;
    const reason = node.stop_reason ?? "не раскрыт";
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  }

  return {
    terminals,
    route,
    unresolvedCount,
    stopReasons: [...reasons.entries()]
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count),
    concentration: terminals[0]?.share ?? 0,
    totalOut,
  };
}

export const shortAddr = (a: string): string => `${a.slice(0, 4)}…${a.slice(-4)}`;
