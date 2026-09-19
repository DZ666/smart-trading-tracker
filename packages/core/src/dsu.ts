/**
 * Раздел 5 ТЗ: сборка кластеров union-find по рёбрам выше порога веса.
 * Порядок принципиален: сначала funding/cex_deposit (сильные),
 * затем co_entry — но только если он связывает компоненты,
 * у каждого из которых уже есть хотя бы одно сильное ребро внутри.
 */
export class DisjointSet<T> {
  private readonly parent = new Map<T, T>();
  private readonly rank = new Map<T, number>();
  private readonly sizes = new Map<T, number>();

  add(x: T): void {
    if (this.parent.has(x)) return;
    this.parent.set(x, x);
    this.rank.set(x, 0);
    this.sizes.set(x, 1);
  }

  find(x: T): T {
    this.add(x);
    let root = x;
    while (this.parent.get(root) !== root) root = this.parent.get(root) as T;
    // path compression
    let cur = x;
    while (this.parent.get(cur) !== root) {
      const next = this.parent.get(cur) as T;
      this.parent.set(cur, root);
      cur = next;
    }
    return root;
  }

  union(a: T, b: T): boolean {
    let ra = this.find(a);
    let rb = this.find(b);
    if (ra === rb) return false;
    const rankA = this.rank.get(ra) ?? 0;
    const rankB = this.rank.get(rb) ?? 0;
    if (rankA < rankB) [ra, rb] = [rb, ra];
    this.parent.set(rb, ra);
    if (rankA === rankB) this.rank.set(ra, rankA + 1);
    this.sizes.set(ra, (this.sizes.get(ra) ?? 1) + (this.sizes.get(rb) ?? 1));
    return true;
  }

  connected(a: T, b: T): boolean {
    return this.find(a) === this.find(b);
  }

  sizeOf(x: T): number {
    return this.sizes.get(this.find(x)) ?? 0;
  }

  groups(): Map<T, T[]> {
    const out = new Map<T, T[]>();
    for (const x of this.parent.keys()) {
      const r = this.find(x);
      const arr = out.get(r);
      if (arr) arr.push(x);
      else out.set(r, [x]);
    }
    return out;
  }
}

export interface ClusterEdgeInput<T> {
  src: T;
  dst: T;
  type: "funding" | "cex_deposit" | "co_entry" | "fingerprint";
  weight: number;
}

export interface ClusterOptions {
  /** рёбра слабее порога игнорируются */
  minWeight: number;
  /** кластер больше этого размера — почти наверняка склейка через сервисный адрес */
  maxClusterSize: number;
  excluded: ReadonlySet<string>;
}

export const DEFAULT_CLUSTER_OPTIONS: ClusterOptions = {
  minWeight: 0.5,
  maxClusterSize: 500,
  excluded: new Set<string>(),
};

const STRONG: ReadonlySet<string> = new Set(["funding", "cex_deposit"]);

export interface ClusterResult {
  clusters: Map<string, string[]>;
  rejectedCoEntry: number;
  oversized: string[];
}

export function buildClusters(
  edges: readonly ClusterEdgeInput<string>[],
  opts: Partial<ClusterOptions> = {},
): ClusterResult {
  const o: ClusterOptions = { ...DEFAULT_CLUSTER_OPTIONS, ...opts };
  const dsu = new DisjointSet<string>();
  const usable = edges.filter(
    (e) =>
      e.weight >= o.minWeight &&
      e.src !== e.dst &&
      !o.excluded.has(e.src) &&
      !o.excluded.has(e.dst),
  );

  // Фаза 1: только сильные рёбра.
  const hasStrongInside = new Set<string>();
  for (const e of usable) {
    if (!STRONG.has(e.type)) continue;
    dsu.union(e.src, e.dst);
    hasStrongInside.add(dsu.find(e.src));
  }

  // Фаза 2: co_entry, только между компонентами с сильной связью внутри.
  let rejectedCoEntry = 0;
  for (const e of usable) {
    if (e.type !== "co_entry") continue;
    const ra = dsu.find(e.src);
    const rb = dsu.find(e.dst);
    if (ra === rb) continue;
    if (!hasStrongInside.has(ra) || !hasStrongInside.has(rb)) {
      rejectedCoEntry++;
      continue;
    }
    dsu.union(e.src, e.dst);
    hasStrongInside.add(dsu.find(e.src));
  }

  // fingerprint — только подтверждение, кластеры им не склеиваем.

  const groups = dsu.groups();
  const clusters = new Map<string, string[]>();
  const oversized: string[] = [];
  for (const [root, members] of groups) {
    if (members.length < 2) continue;
    if (members.length > o.maxClusterSize) {
      oversized.push(root);
      continue;
    }
    clusters.set(root, members.sort());
  }
  return { clusters, rejectedCoEntry, oversized };
}
