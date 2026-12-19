import type { LinkEdge, LinkNode } from "@/components/link-graph";

/**
 * Превращает сырой снимок обхода в читаемую схему движения денег.
 *
 * Сырой граф нечитаем по трём причинам, и каждая лечится отдельно:
 *
 *   1. Раскладка. Силовая укладка показывает плотность, а не маршрут.
 *      Здесь нужен именно маршрут, поэтому позиции считаются явно:
 *      колонка по расстоянию от стартового адреса со знаком (откуда
 *      деньги пришли — влево, куда ушли — вправо), внутри колонки
 *      порядок по времени первого перевода.
 *
 *   2. Количество. Даже правильная раскладка из четырёхсот узлов — каша:
 *      столько marks человек не читает. Поэтому показывается ограниченное
 *      число значимых адресов, остальные сворачиваются в «…» у того узла,
 *      к которому они привязаны. Отбор по сумме, а не по числу связей:
 *      кошелёк команды может иметь ровно один перевод, и выкидывать его
 *      по числу связей нельзя.
 *
 *   3. Прокладки. Транзитная цепочка — это один перевод, растянутый на
 *      N кошельков. Она тоже сворачивается в «…» с числом прыжков.
 *
 * Всё делается на клиенте: раскрытие должно быть мгновенным, а данные
 * для него уже пришли вместе со снимком.
 */

export type ShapedKind = "real" | "group" | "transit" | "bundle";

/**
 * Роль узла в схеме — то, что определяет его полосу на холсте.
 *
 * Тип узла отвечает на вопрос «что это за адрес», роль — на вопрос
 * «чем он занят в этой конкретной схеме». Один и тот же кошелёк в
 * разных обходах может оказаться и прокладкой, и стоком.
 */
export type NodeRole = "creator" | "aggregator" | "wallet" | "transit" | "service";

export interface ShapedNode {
  id: string;
  role: NodeRole;
  lane: string;
  kind: ShapedKind;
  address: string | null;
  node: LinkNode | null;
  count: number;
  members: string[];
  layer: number;
  order: number;
  x: number;
  y: number;
  /** Сколько SOL прошло через свёрнутый узел — подпись внутри ромба. */
  sumLamports?: bigint;
  /** Пучки: суммарный вес участников и их общий тип — для подписи. */
  bundleWeight?: number;
  bundleKind?: LinkNode["kind"];
}

export interface ShapedEdge {
  id: string;
  source: string;
  target: string;
  lamports: string;
  transfers: number;
  /** Номер в хронологии движения денег — то, чего не видно на облаке. */
  seq: number;
  firstAt: string | null;
  lastAt: string | null;
  hops: number;
  via: string[];
  toGroup: boolean;
}

export interface ShapeOptions {
  /** Адрес -> сколько токенов создал. */
  creators: Record<string, number>;
  /** Адрес -> сколько токенов лежит на балансе. */
  holders: Record<string, number>;
  /**
   * Показывать только значимое: стартовый адрес, агрегаторы, держателей
   * токенов, создателей, биржи и миксеры. Всё остальное сворачивается.
   */
  focus: boolean;
  /** Раскладывать по полосам ролей вместо сплошной сетки. */
  lanes: boolean;
  /** Ниже этой суммы адрес считается незначимым и сворачивается. */
  dustLamports: number;
  /** Потолок видимых адресов: сверх него сворачиваются самые мелкие. */
  maxVisible: number;
  expanded: Set<string>;
  showDust: boolean;
  /** Сводить структурно одинаковые адреса в один узел. */
  bundleParallel: boolean;
}

export interface ShapeResult {
  nodes: ShapedNode[];
  edges: ShapedEdge[];
  route: ShapedEdge[];
  hiddenCount: number;
  /** Сколько адресов не влезло в потолок — для подписи в интерфейсе. */
  trimmedCount: number;
  /** Сколько адресов сведено в пучки. */
  bundledCount: number;
  /** Использованные полосы: уровни вложенности, сверху вниз. */
  lanes: { id: string; title: string; layer: number }[];
}

const COL = 260;
const ROW = 72;
/** Сверх этого числа колонка разбивается на подколонки: иначе километр вниз. */
const MAX_PER_COLUMN = 12;
const SUBCOL = 96;
/** Зазор между полосами уровней — рамки не должны слипаться. */
const LANE_GAP = 140;
/** Шаг между узлами вдоль полосы. */
const NODE_GAP = 170;
/** Сколько узлов кладём в один ряд полосы, прежде чем переносить. */
const MAX_PER_ROW = 14;

const time = (v: string | null): number => (v ? Date.parse(v) : Number.MAX_SAFE_INTEGER);
const weight = (n: LinkNode): number => Number(n.in_lamports) + Number(n.out_lamports);

/**
 * Колонка узла: расстояние от стартового адреса со знаком направления.
 * Отрицательная — деньги пришли оттуда, положительная — ушли туда.
 */
function layers(root: string, edges: LinkEdge[]): Map<string, number> {
  const out = new Map<string, number>([[root, 0]]);
  const queue: string[] = [root];

  const outgoing = new Map<string, LinkEdge[]>();
  const incoming = new Map<string, LinkEdge[]>();
  for (const e of edges) {
    if (!outgoing.has(e.src)) outgoing.set(e.src, []);
    if (!incoming.has(e.dst)) incoming.set(e.dst, []);
    outgoing.get(e.src)!.push(e);
    incoming.get(e.dst)!.push(e);
  }

  while (queue.length > 0) {
    const current = queue.shift()!;
    const base = out.get(current)!;
    for (const e of outgoing.get(current) ?? []) {
      if (out.has(e.dst)) continue;
      out.set(e.dst, base + 1);
      queue.push(e.dst);
    }
    for (const e of incoming.get(current) ?? []) {
      if (out.has(e.src)) continue;
      out.set(e.src, base - 1);
      queue.push(e.src);
    }
  }
  return out;
}

export function shapeGraph(
  root: string,
  nodes: LinkNode[],
  edges: LinkEdge[],
  opts: ShapeOptions,
): ShapeResult {
  const byAddr = new Map(nodes.map((n) => [n.address, n]));
  const layerOf = layers(root, edges);

  // --- 1. кто остаётся на схеме ---
  //
  // Держим отдельно то, что нельзя скрывать ни при каких настройках:
  // стартовый адрес, взятые в наблюдение и всё, что не является рядовым
  // кошельком (биржа, хаб, миксер) — такие узлы и есть ответ на вопрос
  // «куда делись деньги», их сворачивать бессмысленно.
  // Агрегаторов считаем по всему снимку, до отбора: иначе узел,
  // сводящий на себя средства, может не попасть в выборку и тем самым
  // перестать считаться агрегатором — ровно тот случай, ради которого
  // всё и строится.
  const rawIn = new Map<string, bigint>();
  const rawOut = new Map<string, bigint>();
  const rawInDeg = new Map<string, number>();
  for (const e of edges) {
    rawIn.set(e.dst, (rawIn.get(e.dst) ?? 0n) + BigInt(e.lamports));
    rawOut.set(e.src, (rawOut.get(e.src) ?? 0n) + BigInt(e.lamports));
    rawInDeg.set(e.dst, (rawInDeg.get(e.dst) ?? 0) + 1);
  }
  // Агрегатор — это не любой узел, куда что-то стеклось, а тот, где
  // осела заметная сумма. Без порога под определение попадает каждый
  // получатель пыли с двумя входами, а таких в веере тысячи: именно
  // из-за этого «значимыми» оказывалась вся схема.
  const aggregatorFloor = opts.dustLamports > 0
    ? BigInt(Math.round(opts.dustLamports * 10))
    : 0n;

  const isAggregator = (addr: string): boolean => {
    const ins = rawIn.get(addr) ?? 0n;
    const outs = rawOut.get(addr) ?? 0n;
    if ((rawInDeg.get(addr) ?? 0) < 2) return false;
    if (ins < aggregatorFloor) return false;
    return ins > 0n && outs * 4n < ins;
  };

  // Всегда видны только стартовый адрес и то, что взято в наблюдение:
  // это выбор человека, и отменять его отбором нельзя.
  const always = new Set<string>([root]);
  for (const n of nodes) if (n.watched) always.add(n.address);

  // Остальные важные роли проходят тот же порог значимости, что и
  // обычные узлы: биржа, получившая пыль, схему не объясняет.
  const notable = nodes.filter((n) => {
    if (always.has(n.address)) return false;
    const big = weight(n) >= opts.dustLamports;
    if ((opts.creators[n.address] ?? 0) > 0) return true;
    if ((opts.holders[n.address] ?? 0) > 0) return true;
    if (isAggregator(n.address)) return true;
    return n.kind !== "wallet" && big;
  });

  const ordinary = opts.focus
    ? []
    : nodes.filter(
        (n) => !always.has(n.address) && !notable.some((x) => x.address === n.address),
      );

  // Единый потолок на число узлов. Раньше его обходили «важные» роли, и
  // схема разрасталась до тысяч марок — столько глазом не читается ни
  // при какой раскладке.
  const ranked = [...notable, ...ordinary]
    .filter((n) => opts.showDust || weight(n) >= opts.dustLamports)
    .sort((a, b) => weight(b) - weight(a));

  const room = Math.max(0, opts.maxVisible - always.size);
  const visible = new Set(always);
  for (const n of ranked.slice(0, room)) visible.add(n.address);

  const trimmedCount = nodes.length - visible.size;
  const pinned = always;

  // --- 1б. пучки: структурно одинаковые адреса сводятся в один узел ---
  //
  // Двадцать кошельков, каждый из которых получил от одного адреса и
  // отдал в один и тот же финальный, — это не двадцать разных фактов, а
  // один: веер. По отдельности они неразличимы ни визуально, ни по сути,
  // и занимают место, в котором теряется собственно маршрут.
  //
  // Признак — совпадение окружения: одинаковые множества отправителей и
  // получателей среди видимых узлов. Это строгое условие, поэтому в один
  // пучок не попадут адреса с разной ролью в схеме.
  const bundleOf = new Map<string, string>();
  const bundles = new Map<string, { id: string; members: string[] }>();

  if (opts.bundleParallel) {
    const inOf = new Map<string, Set<string>>();
    const outOf = new Map<string, Set<string>>();
    for (const e of edges) {
      if (!visible.has(e.src) || !visible.has(e.dst)) continue;
      if (!outOf.has(e.src)) outOf.set(e.src, new Set());
      if (!inOf.has(e.dst)) inOf.set(e.dst, new Set());
      outOf.get(e.src)!.add(e.dst);
      inOf.get(e.dst)!.add(e.src);
    }

    const bySignature = new Map<string, string[]>();
    for (const addr of visible) {
      // Стартовый адрес и взятые в наблюдение всегда остаются собой:
      // именно их и смотрят, сводить их в пучок бессмысленно.
      if (addr === root || byAddr.get(addr)?.watched) continue;
      const ins = [...(inOf.get(addr) ?? [])].sort().join(",");
      const outs = [...(outOf.get(addr) ?? [])].sort().join(",");
      if (ins === "" && outs === "") continue;
      const key = `${ins}|${outs}`;
      if (!bySignature.has(key)) bySignature.set(key, []);
      bySignature.get(key)!.push(addr);
    }

    let n = 0;
    for (const members of bySignature.values()) {
      if (members.length < 2) continue;
      const id = `bundle:${n++}`;
      if (opts.expanded.has(id)) continue;
      members.sort();
      bundles.set(id, { id, members });
      for (const m of members) bundleOf.set(m, id);
    }
  }

  // --- 2. скрытые вешаются на ближайшего видимого соседа ---
  const anchorOf = new Map<string, { anchor: string; dir: "in" | "out" }>();
  for (const e of edges) {
    const pairs: [string, string, "in" | "out"][] = [
      [e.dst, e.src, "out"], // скрытый получатель висит на отправителе
      [e.src, e.dst, "in"],  // скрытый отправитель висит на получателе
    ];
    for (const [hidden, anchor, dir] of pairs) {
      if (visible.has(hidden) || !visible.has(anchor)) continue;
      const prev = anchorOf.get(hidden);
      if (prev) {
        const a = byAddr.get(prev.anchor);
        const b = byAddr.get(anchor);
        // При нескольких вариантах якорем становится более весомый:
        // мелочь должна собираться у значимого узла, а не у соседней пыли.
        if (a && b && weight(b) <= weight(a)) continue;
      }
      anchorOf.set(hidden, { anchor, dir });
    }
  }

  const groups = new Map<string, { id: string; anchor: string; dir: "in" | "out"; members: string[] }>();
  const groupOf = new Map<string, string>();
  for (const [hidden, { anchor, dir }] of anchorOf) {
    const id = `group:${anchor}:${dir}`;
    if (opts.expanded.has(id)) { visible.add(hidden); continue; }
    if (!groups.has(id)) groups.set(id, { id, anchor, dir, members: [] });
    groups.get(id)!.members.push(hidden);
    groupOf.set(hidden, id);
  }
  // Группа из одного адреса ничего не экономит — показываем его как есть.
  for (const [id, g] of [...groups]) {
    if (g.members.length > 1) continue;
    groups.delete(id);
    for (const m of g.members) { groupOf.delete(m); visible.add(m); }
  }

  const resolve = (addr: string): string | null =>
    groupOf.get(addr) ?? bundleOf.get(addr) ?? (visible.has(addr) ? addr : null);

  // --- 3. узлы ---
  const shaped = new Map<string, ShapedNode>();
  for (const n of nodes) {
    if (!visible.has(n.address) || bundleOf.has(n.address)) continue;
    shaped.set(n.address, {
      id: n.address, kind: "real", role: "wallet", lane: "wallet", address: n.address, node: n,
      count: 1, members: [n.address],
      layer: layerOf.get(n.address) ?? 0, order: 0, x: 0, y: 0,
    });
  }
  for (const b of bundles.values()) {
    const first = byAddr.get(b.members[0]!);
    shaped.set(b.id, {
      id: b.id, kind: "bundle", role: "wallet", lane: "wallet", address: null, node: null,
      count: b.members.length, members: b.members,
      layer: layerOf.get(b.members[0]!) ?? 0, order: 0, x: 0, y: 0,
      bundleWeight: b.members.reduce((acc, m) => {
        const node = byAddr.get(m);
        return acc + (node ? weight(node) : 0);
      }, 0),
      bundleKind: first?.kind ?? "wallet",
    });
  }
  for (const g of groups.values()) {
    shaped.set(g.id, {
      id: g.id, kind: "group", role: "transit", lane: "transit", address: null, node: null,
      count: g.members.length, members: g.members,
      layer: (layerOf.get(g.anchor) ?? 0) + (g.dir === "out" ? 1 : -1),
      order: 0, x: 0, y: 0,
    });
  }

  // --- 4. рёбра, со сведением дублей после сворачивания ---
  const merged = new Map<string, ShapedEdge>();
  for (const e of edges) {
    const src = resolve(e.src);
    const dst = resolve(e.dst);
    if (src === null || dst === null || src === dst) continue;
    if (!shaped.has(src) || !shaped.has(dst)) continue;

    const id = `${src}->${dst}`;
    const prev = merged.get(id);
    if (prev) {
      prev.lamports = String(BigInt(prev.lamports) + BigInt(e.lamports));
      prev.transfers += e.transfers;
      if (time(e.first_at) < time(prev.firstAt)) prev.firstAt = e.first_at;
      if (Date.parse(e.last_at ?? "") > Date.parse(prev.lastAt ?? "")) prev.lastAt = e.last_at;
      continue;
    }
    merged.set(id, {
      id, source: src, target: dst,
      lamports: e.lamports, transfers: e.transfers, seq: 0,
      firstAt: e.first_at, lastAt: e.last_at,
      hops: e.hops, via: e.via,
      toGroup: shaped.get(dst)?.kind === "group" || shaped.get(src)?.kind === "group",
    });
  }

  // --- 5. прокладки: транзит становится узлом «…» с числом прыжков ---
  const finalEdges: ShapedEdge[] = [];
  let transitHidden = 0;
  for (const e of merged.values()) {
    const transitId = `transit:${e.id}`;
    if (e.hops <= 1 || e.via.length === 0 || opts.expanded.has(transitId)) {
      finalEdges.push(e);
      continue;
    }
    const srcLayer = shaped.get(e.source)?.layer ?? 0;
    shaped.set(transitId, {
      id: transitId, kind: "transit", role: "transit", lane: "transit", address: null, node: null,
      count: e.via.length, members: e.via,
      layer: srcLayer + 1, order: 0, x: 0, y: 0,
    });
    transitHidden += e.via.length;

    finalEdges.push({ ...e, id: `${e.source}->${transitId}`, target: transitId, toGroup: true });
    finalEdges.push({ ...e, id: `${transitId}->${e.target}`, source: transitId, toGroup: true });
    const target = shaped.get(e.target);
    if (target && target.layer <= srcLayer + 1) target.layer = srcLayer + 2;
  }

  // --- 7. роли: чем узел занят в этой схеме ---
  //
  // Агрегатор — то, ради чего всё и строится: несколько входов и почти
  // ничего на выходе, то есть средства сведены и осели. Прокладка —
  // наоборот: сколько пришло, столько и ушло.
  const inFlow = new Map<string, bigint>();
  const outFlow = new Map<string, bigint>();
  const inDeg = new Map<string, number>();
  const outDeg = new Map<string, number>();
  for (const e of finalEdges) {
    inFlow.set(e.target, (inFlow.get(e.target) ?? 0n) + BigInt(e.lamports));
    outFlow.set(e.source, (outFlow.get(e.source) ?? 0n) + BigInt(e.lamports));
    inDeg.set(e.target, (inDeg.get(e.target) ?? 0) + 1);
    outDeg.set(e.source, (outDeg.get(e.source) ?? 0) + 1);
  }

  const roleOf = (n: ShapedNode): NodeRole => {
    if (n.kind !== "real") return "transit";
    if (n.address !== null && (opts.creators[n.address] ?? 0) > 0) return "creator";
    if (n.node && n.node.kind !== "wallet" && n.node.kind !== "hub") return "service";

    const ins = inFlow.get(n.id) ?? 0n;
    const outs = outFlow.get(n.id) ?? 0n;
    const sources = inDeg.get(n.id) ?? 0;

    // Порог в четверть: точного равенства не бывает — комиссии,
    // округление, частичный вывод. Важно, осело или прошло насквозь.
    if (sources >= 2 && ins > 0n && outs * 4n < ins) return "aggregator";
    if (ins > 0n && outs > 0n && (outDeg.get(n.id) ?? 0) > 0) return "transit";
    return "wallet";
  };

  for (const n of shaped.values()) {
    n.role = n.id === root ? "wallet" : roleOf(n);
    n.lane = `depth:${n.layer}`;
  }

  // Свёрнутому узлу нужна подпись по существу — сколько денег через
  // него прошло. Для группы это сумма всех её связей, для транзита —
  // объём самой цепочки: вход и выход там один и тот же перевод, и
  // складывать их значило бы удвоить сумму.
  for (const n of shaped.values()) {
    if (n.kind === "real") continue;
    const touching = finalEdges.filter((e) => e.source === n.id || e.target === n.id);
    if (touching.length === 0) continue;
    n.sumLamports = n.kind === "transit"
      ? touching.reduce((acc, e) => (BigInt(e.lamports) > acc ? BigInt(e.lamports) : acc), 0n)
      : touching.reduce((acc, e) => acc + BigInt(e.lamports), 0n);
  }

  // --- 8. хронология ---
  const ordered = [...finalEdges].sort((a, b) => time(a.firstAt) - time(b.firstAt));
  ordered.forEach((e, i) => (e.seq = i + 1));

  const firstSeen = new Map<string, number>([[root, -1]]);
  for (const e of ordered) {
    if (!firstSeen.has(e.source)) firstSeen.set(e.source, e.seq);
    if (!firstSeen.has(e.target)) firstSeen.set(e.target, e.seq);
  }

  // --- 9. позиции ---
  //
  // Поток идёт снизу вверх, а полоса — это уровень вложенности от
  // стартового адреса. Внизу то, откуда деньги пришли, в середине сам
  // адрес, выше — первый круг получателей, второй и так далее.
  //
  // Почему вертикально, а не слева направо: уровней обычно единицы, а
  // узлов на уровне — десятки. Широкий экран даёт место как раз вдоль
  // полосы, и на каждом уровне помещается весь его состав без переносов
  // в подколонки, которые прежде рвали ряд на куски.
  const byLayer = new Map<number, ShapedNode[]>();
  for (const n of shaped.values()) {
    if (!byLayer.has(n.layer)) byLayer.set(n.layer, []);
    byLayer.get(n.layer)!.push(n);
  }

  const layerKeys = [...byLayer.keys()].sort((a, b) => a - b);
  const lanes: { id: string; title: string; layer: number }[] = [];

  if (!opts.lanes) {
    for (const [layer, list] of byLayer) {
      list.sort((a, b) => (firstSeen.get(a.id) ?? 1e9) - (firstSeen.get(b.id) ?? 1e9));
      const rows = Math.min(list.length, MAX_PER_COLUMN);
      const height = (rows - 1) * ROW;
      list.forEach((n, i) => {
        n.order = i;
        n.x = layer * COL + Math.floor(i / MAX_PER_COLUMN) * SUBCOL;
        n.y = (i % MAX_PER_COLUMN) * ROW - height / 2;
      });
    }
  } else {
    // Полосы укладываются снизу вверх: слой -2 ниже слоя -1, тот ниже
    // старта, и так далее. В координатах холста «выше» — это меньший y,
    // поэтому идём от нуля в минус.
    let bottom = 0;
    for (const layer of layerKeys) {
      const list = byLayer.get(layer)!;
      list.sort((a, b) => (firstSeen.get(a.id) ?? 1e9) - (firstSeen.get(b.id) ?? 1e9));

      const perRow = Math.max(1, Math.min(list.length, MAX_PER_ROW));
      const rows = Math.ceil(list.length / perRow);
      const laneHeight = rows * ROW;
      const rowWidth = (perRow - 1) * NODE_GAP;

      list.forEach((n, i) => {
        n.order = i;
        n.x = (i % perRow) * NODE_GAP - rowWidth / 2;
        n.y = bottom - laneHeight + Math.floor(i / perRow) * ROW;
      });

      lanes.push({
        id: `depth:${layer}`,
        layer,
        title:
          layer === 0
            ? "стартовый адрес"
            : layer > 0
              ? `уровень ${layer} — куда ушли`
              : `уровень ${-layer} — откуда пришли`,
      });

      bottom -= laneHeight + LANE_GAP;
    }
    // Снизу вверх: нижние полосы — источники, поэтому список
    // разворачиваем, чтобы он читался в порядке отрисовки.
    lanes.reverse();
  }

  return {
    nodes: [...shaped.values()],
    edges: finalEdges,
    route: ordered.filter((e) => shaped.get(e.source)?.kind !== "transit"),
    lanes,
    hiddenCount: groupOf.size + transitHidden,
    trimmedCount,
    bundledCount: bundleOf.size,
  };
}
