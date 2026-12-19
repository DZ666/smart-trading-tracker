import {
  extractCreatedMints, extractTransfers, programsOf,
  type CreatedMint, type ExtractedTransfer,
} from "./extract";
import type { HubRow } from "./hubs";
import { classifyAddress, type NodeKind } from "./labels";
import { batchSize, getTransactions, signaturesFor, stats } from "./rpc";
import {
  cachedTransfers, saveCreatedMints, saveTransfers,
  type EdgeSnapshot, type NodeSnapshot, type RunParams, type RunProgress,
} from "./store";

/**
 * Обход вширь по истории переводов от стартового адреса.
 *
 * Правила остановки (раздел «Правила остановки» задачи):
 *   1. известная биржа / сервисный адрес — узел рисуется, дальше не идём;
 *   2. автопорог по числу контрагентов — адрес помечается hub;
 *   3. глубина — мягкий потолок, поднимается ручным раскрытием;
 *   4. общий бюджет адресов — чтобы один запуск не жил вечно.
 *
 * Порог по степени специально сделан мягким: он будет ошибочно ловить
 * активные кошельки команды, а это самые ценные узлы. Поэтому hub — не
 * приговор, а свёрнутый узел с кнопкой раскрытия.
 */

interface WalkNode {
  address: string;
  depth: number;
  kind: NodeKind;
  label: string | null;
  inLamports: bigint;
  outLamports: bigint;
  txCount: number;
  counterparties: Set<string>;
  firstAt: Date | null;
  lastAt: Date | null;
  expanded: boolean;
  stopReason: string | null;
}

interface WalkEdge {
  src: string;
  dst: string;
  lamports: bigint;
  transfers: number;
  firstAt: Date | null;
  lastAt: Date | null;
  signatures: string[];
}

export interface WalkResult {
  nodes: NodeSnapshot[];
  edges: EdgeSnapshot[];
  progress: RunProgress;
}

const key = (src: string, dst: string): string => `${src}>${dst}`;

export class Walk {
  private readonly nodes = new Map<string, WalkNode>();
  private readonly edges = new Map<string, WalkEdge>();
  private readonly visited = new Set<string>();
  private queue: { address: string; depth: number }[] = [];
  private transfersSeen = 0;
  private skipped = 0;
  private cached = 0;
  private scanned = 0;
  private rawFound = 0;
  private mintsFound = 0;
  private stage: string = "старт";
  private lastSkipReason: string | null = null;
  private written = 0;
  private maxDepthReached = 0;
  private current: string | null = null;
  cancelled = false;

  /**
   * Адреса-перекрёстки из link_hub: встречаются при разных корнях, то
   * есть связаны со всеми подряд. Раскрывать их бессмысленно — они
   * только съедают бюджет.
   */
  private readonly services: ReadonlyMap<string, HubRow>;

  constructor(
    readonly root: string,
    private params: RunParams,
    private readonly onProgress: (p: RunProgress) => void,
    services: ReadonlyMap<string, HubRow> = new Map(),
  ) {
    // Сам корень гасить нельзя: его выбрал человек, и если он попал в
    // справочник — это его право, обход всё равно должен пойти.
    const own = new Map(services);
    own.delete(root);
    this.services = own;

    this.touch(root, 0);
    this.queue.push({ address: root, depth: 0 });
  }

  private touch(address: string, depth: number): WalkNode {
    const existing = this.nodes.get(address);
    if (existing) {
      if (depth < existing.depth) existing.depth = depth;
      return existing;
    }
    const c = classifyAddress(address);
    const node: WalkNode = {
      address, depth, kind: c.kind, label: c.label,
      inLamports: 0n, outLamports: 0n, txCount: 0,
      counterparties: new Set(), firstAt: null, lastAt: null,
      expanded: false, stopReason: c.stopReason,
    };
    this.nodes.set(address, node);
    return node;
  }

  private record(t: ExtractedTransfer): void {
    const src = this.nodes.get(t.src) ?? this.touch(t.src, 99);
    const dst = this.nodes.get(t.dst) ?? this.touch(t.dst, 99);

    src.outLamports += t.amount;
    dst.inLamports += t.amount;
    src.counterparties.add(t.dst);
    dst.counterparties.add(t.src);

    for (const n of [src, dst]) {
      if (!n.firstAt || t.blockTime < n.firstAt) n.firstAt = t.blockTime;
      if (!n.lastAt || t.blockTime > n.lastAt) n.lastAt = t.blockTime;
    }

    const k = key(t.src, t.dst);
    const edge = this.edges.get(k);
    if (edge) {
      edge.lamports += t.amount;
      edge.transfers++;
      if (!edge.firstAt || t.blockTime < edge.firstAt) edge.firstAt = t.blockTime;
      if (!edge.lastAt || t.blockTime > edge.lastAt) edge.lastAt = t.blockTime;
      if (edge.signatures.length < 50 && !edge.signatures.includes(t.signature)) {
        edge.signatures.push(t.signature);
      }
    } else {
      this.edges.set(k, {
        src: t.src, dst: t.dst, lamports: t.amount, transfers: 1,
        firstAt: t.blockTime, lastAt: t.blockTime, signatures: [t.signature],
      });
    }
  }

  /**
   * Учитывает переводы в графе и возвращает те из них, что относятся к
   * обходимому адресу. Остальные отбрасываются: иначе в граф протекут
   * чужие переводы из тех же транзакций.
   */
  private absorb(
    transfers: readonly ExtractedTransfer[],
    address: string,
    depth: number,
  ): ExtractedTransfer[] {
    const mine: ExtractedTransfer[] = [];
    for (const t of transfers) {
      if (t.src !== address && t.dst !== address) continue;
      this.touch(t.src === address ? t.dst : t.src, depth + 1);
      this.record(t);
      this.transfersSeen++;
      mine.push(t);
    }
    return mine;
  }

  /**
   * Каких контрагентов вообще рассматривать для очереди.
   *
   * В быстром режиме — только главное русло: контрагенты сортируются по
   * обороту с этим адресом, берутся первые branchTopK и отбрасываются
   * те, на кого пришлась доля меньше branchMinShare. Смысл в том, что
   * структура схемы видна по крупным переводам, а тысяча мелких — это
   * шум, ради которого делаются тысячи запросов.
   *
   * Сами мелкие контрагенты из графа не исчезают: они уже записаны как
   * узлы и рёбра, просто не раскрываются дальше.
   */
  private branches(node: WalkNode): string[] {
    const all = [...node.counterparties];
    if (this.params.mode !== "quick") return all;

    const volume = (cp: string): bigint =>
      (this.edges.get(key(node.address, cp))?.lamports ?? 0n) +
      (this.edges.get(key(cp, node.address))?.lamports ?? 0n);

    const total = all.reduce((acc, cp) => acc + volume(cp), 0n);
    if (total === 0n) return all.slice(0, this.params.branchTopK);

    return all
      .map((cp) => ({ cp, v: volume(cp) }))
      .filter(({ v }) => Number((v * 10000n) / total) / 10000 >= this.params.branchMinShare)
      .sort((a, b) => (a.v < b.v ? 1 : a.v > b.v ? -1 : 0))
      .slice(0, this.params.branchTopK)
      .map(({ cp }) => cp);
  }

  private progress(): RunProgress {
    return {
      processed: this.visited.size,
      queued: this.queue.length,
      transfers: this.transfersSeen,
      written: this.written,
      depth: this.maxDepthReached,
      rpcCalls: stats.calls,
      rpcRequests: stats.requests,
      rate: stats.rate,
      coolingMs: stats.coolingMs,
      cached: this.cached,
      scanned: this.scanned,
      rawFound: this.rawFound,
      mints: this.mintsFound,
      stage: this.stage,
      skipped: this.skipped,
      skipReason: this.lastSkipReason,
      current: this.current,
    };
  }

  /** Раскрывает один адрес: подписи -> транзакции -> переводы. */
  private async visit(address: string, depth: number): Promise<void> {
    this.visited.add(address);
    this.current = address;
    this.maxDepthReached = Math.max(this.maxDepthReached, depth);

    const node = this.touch(address, depth);

    const sigOpts: {
      limit: number; since?: number; until?: number; onPage?: (n: number) => void;
    } = {
      limit: this.params.sigLimitPerAddress,
      onPage: (collected) => {
        this.stage = `сбор подписей (${collected})`;
        this.onProgress(this.progress());
      },
    };
    if (this.params.since !== null) sigOpts.since = this.params.since;
    if (this.params.until !== null) sigOpts.until = this.params.until;

    // Сбор подписей — единственный шаг без промежуточного прогресса,
    // и на горячем адресе он идёт заметно долго. Без отметки стадии
    // экран показывает нули и выглядит зависшим.
    this.stage = "сбор подписей";
    this.onProgress(this.progress());

    const sigs = await signaturesFor(address, sigOpts);
    node.txCount = sigs.length;
    this.stage = "разбор транзакций";

    const batch: ExtractedTransfer[] = [];
    const mints: CreatedMint[] = [];

    // Разбираем пачками: один POST на десятки транзакций вместо запроса
    // на каждую. Из пачки заранее выбрасываем то, что уже лежит в базе —
    // при обходе связанных адресов это половина истории.
    const chunk = batchSize();
    for (let i = 0; i < sigs.length; i += chunk) {
      if (this.cancelled) return;

      const slice = sigs.slice(i, i + chunk);

      // Уже разобранные подписи берём из базы, а не из сети. Именно
      // берём, а не пропускаем: их переводы нужны графу так же, как
      // свежескачанные, иначе повторный анализ адреса даёт пустую схему.
      const known = await cachedTransfers(slice.map((s) => s.signature));
      this.cached += known.size;
      for (const list of known.values()) {
        this.scanned++;
        this.rawFound += list.length;
        this.absorb(list, address, depth);
      }

      const fresh = slice.filter((s) => !known.has(s.signature));
      if (fresh.length === 0) {
        this.onProgress(this.progress());
        continue;
      }

      let txs: Awaited<ReturnType<typeof getTransactions>>;
      try {
        txs = await getTransactions(fresh.map((s) => s.signature));
      } catch (err) {
        this.skipped += fresh.length;
        this.lastSkipReason = (err as Error).message;
        // Отдельная пачка могла не прийти по случайности, но если не
        // пришло ничего и находок нет — узел не работает, и крутить
        // обход дальше бессмысленно.
        if (this.skipped > 200 && this.transfersSeen === 0) throw err;
        continue;
      }

      for (let j = 0; j < fresh.length; j++) {
        const tx = txs[j];
        const sig = fresh[j]!.signature;
        if (!tx) {
          this.skipped++;
          continue;
        }
        this.scanned++;
        const found = extractTransfers(sig, tx);
        this.rawFound += found.length;
        batch.push(...this.absorb(found, address, depth));

        // Запуски токенов ловим здесь же: транзакция уже скачана, и
        // разбор её на создание минта не стоит ни одного запроса.
        const minted = extractCreatedMints(tx, programsOf(tx));
        if (minted.length > 0) mints.push(...minted);
      }

      if (batch.length >= 300) {
        this.written += await saveTransfers(batch.splice(0, batch.length));
      }
      this.onProgress(this.progress());
    }

    if (batch.length > 0) this.written += await saveTransfers(batch);
    if (mints.length > 0) {
      this.mintsFound += await saveCreatedMints(mints).catch(() => 0);
    }

    this.stage = "ожидание очереди";
    node.expanded = true;

    // Очередь пополняется контрагентами, прошедшими правила остановки.
    for (const cp of this.branches(node)) {
      if (this.visited.has(cp) || this.queue.some((q) => q.address === cp)) continue;
      const child = this.touch(cp, depth + 1);
      const c = classifyAddress(cp);
      if (!c.expandable) {
        child.stopReason = c.stopReason;
        continue;
      }
      const hub = this.services.get(cp);
      if (hub) {
        child.kind = "service";
        child.stopReason = hub.manual
          ? "помечен сервисным вручную"
          : `перекрёсток: встречался в ${hub.runs} запусках с ${hub.roots} разных корней`;
        continue;
      }
      if (depth + 1 > this.params.maxDepth) {
        child.stopReason = `достигнута глубина ${this.params.maxDepth} — раскрыть вручную`;
        continue;
      }
      if (this.visited.size + this.queue.length >= this.params.maxAddresses) {
        child.stopReason = "исчерпан бюджет адресов на запуск";
        continue;
      }
      this.queue.push({ address: cp, depth: depth + 1 });
    }
  }

  /** Прогоняет очередь до конца или до отмены. */
  async run(): Promise<void> {
    while (this.queue.length > 0 && !this.cancelled) {
      const item = this.queue.shift()!;
      if (this.visited.has(item.address)) continue;
      await this.visit(item.address, item.depth);
      this.applyHubRule();
      this.onProgress(this.progress());
    }
    this.current = null;
  }

  /**
   * Восстанавливает состояние из сохранённого снимка.
   *
   * Нужно, чтобы «продолжить» работало и после перезапуска сервера:
   * заново обходить уже пройденные адреса ради тех же данных — это
   * тысячи лишних запросов к RPC.
   */
  hydrate(nodes: readonly NodeSnapshot[], edges: readonly EdgeSnapshot[]): void {
    for (const n of nodes) {
      this.nodes.set(n.address, {
        address: n.address, depth: n.depth, kind: n.kind, label: n.label,
        inLamports: n.inLamports, outLamports: n.outLamports, txCount: n.txCount,
        counterparties: new Set(), firstAt: n.firstAt, lastAt: n.lastAt,
        expanded: n.expanded, stopReason: n.stopReason,
      });
      if (n.expanded) this.visited.add(n.address);
    }

    for (const e of edges) {
      // Транзит в снимке схлопнут; для продолжения важны концы цепочки,
      // промежуточные адреса уже посещены и в очередь не нужны.
      this.edges.set(key(e.src, e.dst), {
        src: e.src, dst: e.dst, lamports: e.lamports, transfers: e.transfers,
        firstAt: e.firstAt, lastAt: e.lastAt, signatures: [...e.signatures],
      });
      this.nodes.get(e.src)?.counterparties.add(e.dst);
      this.nodes.get(e.dst)?.counterparties.add(e.src);
    }
  }

  /**
   * Продолжение обхода: в очередь становится всё, что осталось
   * нераскрытым и раскрываемо по правилам остановки.
   *
   * Хабы сюда намеренно не попадают: их свернул автопорог, и разворачивать
   * их скопом — значит снова получить кашу. Для них есть ручное раскрытие.
   */
  async resume(params: RunParams): Promise<number> {
    this.params = params;
    this.cancelled = false;

    let queued = 0;
    for (const node of this.nodes.values()) {
      if (node.expanded || this.visited.has(node.address)) continue;
      if (node.kind !== "wallet") continue;
      if (!classifyAddress(node.address).expandable) continue;
      if (node.depth > params.maxDepth) continue;
      if (this.queue.some((q) => q.address === node.address)) continue;
      node.stopReason = null;
      this.queue.push({ address: node.address, depth: node.depth });
      queued++;
    }

    if (queued > 0) await this.run();
    return queued;
  }

  /** Сколько узлов ждут продолжения. */
  pendingCount(): number {
    let n = 0;
    for (const node of this.nodes.values()) {
      if (node.expanded || node.kind !== "wallet") continue;
      if (!classifyAddress(node.address).expandable) continue;
      n++;
    }
    return n;
  }

  /** Ручное раскрытие: помещает адрес обратно в очередь на N уровней. */
  async expand(address: string, levels: number): Promise<void> {
    const node = this.nodes.get(address);
    if (!node) return;
    const c = classifyAddress(address);
    if (!c.expandable) return;

    this.visited.delete(address);
    node.stopReason = null;
    node.kind = "wallet";
    this.params = { ...this.params, maxDepth: node.depth + Math.max(1, levels) };
    this.queue.push({ address, depth: node.depth });
    await this.run();
  }

  /**
   * Автопорог по степени узла. Считается после каждого шага, а не один
   * раз в конце: иначе обход успеет уйти вглубь через хаб.
   */
  private applyHubRule(): void {
    for (const node of this.nodes.values()) {
      if (node.kind !== "wallet") continue;
      if (node.address === this.root) continue;
      if (node.counterparties.size > this.params.hubThreshold) {
        node.kind = "hub";
        node.stopReason = `контрагентов ${node.counterparties.size} > порога ${this.params.hubThreshold}`;
        this.queue = this.queue.filter((q) => q.address !== node.address);
      }
    }
  }

  snapshot(): WalkResult {
    const nodes: NodeSnapshot[] = [...this.nodes.values()].map((n) => ({
      address: n.address,
      depth: Math.min(n.depth, 99),
      kind: n.kind,
      label: n.label,
      degree: n.counterparties.size,
      inLamports: n.inLamports,
      outLamports: n.outLamports,
      txCount: n.txCount,
      firstAt: n.firstAt,
      lastAt: n.lastAt,
      expanded: n.expanded,
      stopReason: n.stopReason,
      score: {},
    }));

    let edges: EdgeSnapshot[] = [...this.edges.values()].map((e) => ({
      src: e.src, dst: e.dst, lamports: e.lamports, transfers: e.transfers,
      hops: 1, via: [], firstAt: e.firstAt, lastAt: e.lastAt, signatures: e.signatures,
    }));

    if (this.params.collapseTransit) edges = collapseTransit(nodes, edges, this.root);

    return { nodes, edges, progress: this.progress() };
  }
}

/**
 * Схлопывает транзитные цепочки в одну стрелку.
 *
 * Признак транзита: у узла ровно один вход и один выход, суммы близки
 * (разница до 5% — комиссии и округление), интервал — минуты. Такой
 * кошелёк не несёт смысла сам по себе, он только переносит деньги, и на
 * графе занимает место, которое нужно значимым узлам.
 */
export function collapseTransit(
  nodes: NodeSnapshot[],
  edges: EdgeSnapshot[],
  root: string,
): EdgeSnapshot[] {
  const byAddr = new Map(nodes.map((n) => [n.address, n]));
  const incoming = new Map<string, EdgeSnapshot[]>();
  const outgoing = new Map<string, EdgeSnapshot[]>();
  for (const e of edges) {
    (incoming.get(e.dst) ?? incoming.set(e.dst, []).get(e.dst)!).push(e);
    (outgoing.get(e.src) ?? outgoing.set(e.src, []).get(e.src)!).push(e);
  }

  const TRANSIT_WINDOW_MS = 30 * 60 * 1000;
  const isTransit = (addr: string): boolean => {
    if (addr === root) return false;
    const node = byAddr.get(addr);
    if (!node || node.kind !== "wallet") return false;
    const ins = incoming.get(addr) ?? [];
    const outs = outgoing.get(addr) ?? [];
    if (ins.length !== 1 || outs.length !== 1) return false;

    const a = ins[0]!;
    const b = outs[0]!;
    if (b.dst === a.src) return false;

    const inAmt = Number(a.lamports);
    const outAmt = Number(b.lamports);
    if (inAmt === 0) return false;
    if (Math.abs(inAmt - outAmt) / inAmt > 0.05) return false;

    const t1 = a.lastAt?.getTime();
    const t2 = b.firstAt?.getTime();
    if (t1 === undefined || t2 === undefined) return false;
    return t2 >= t1 && t2 - t1 <= TRANSIT_WINDOW_MS;
  };

  const used = new Set<EdgeSnapshot>();
  const result: EdgeSnapshot[] = [];

  for (const start of edges) {
    if (used.has(start)) continue;
    if (isTransit(start.src)) continue; // цепочку собираем от её начала

    let current = start;
    const via: string[] = [];
    const sigs = [...start.signatures];
    let lamports = start.lamports;
    let transfers = start.transfers;
    let lastAt = start.lastAt;
    used.add(start);

    while (isTransit(current.dst)) {
      const next = (outgoing.get(current.dst) ?? [])[0];
      if (!next || used.has(next)) break;
      via.push(current.dst);
      used.add(next);
      transfers += next.transfers;
      lamports = next.lamports < lamports ? next.lamports : lamports;
      lastAt = next.lastAt;
      for (const s of next.signatures) if (sigs.length < 50) sigs.push(s);
      current = next;
    }

    result.push(
      via.length === 0
        ? start
        : {
            src: start.src, dst: current.dst, lamports, transfers,
            hops: via.length + 1, via, firstAt: start.firstAt, lastAt,
            signatures: sigs,
          },
    );
  }

  return result;
}
