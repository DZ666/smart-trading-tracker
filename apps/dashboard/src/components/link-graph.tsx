"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import cytoscape from "cytoscape";
import { shapeGraph, type ShapedEdge, type ShapedNode } from "@/lib/links/shape";
import { condenseToValuable, isValuable } from "@/lib/links/condense";

export interface LinkNode {
  address: string;
  depth: number;
  kind: "wallet" | "cex" | "service" | "hub" | "mixer";
  label: string | null;
  degree: number;
  in_lamports: string;
  out_lamports: string;
  tx_count: number;
  expanded: boolean;
  stop_reason: string | null;
  watched: boolean;
}

export interface LinkEdge {
  src: string;
  dst: string;
  lamports: string;
  transfers: number;
  hops: number;
  via: string[];
  first_at: string | null;
  last_at: string | null;
}

const LAMPORTS = 1e9;
const PAD = 50;
const sol = (v: string): number => Number(v) / LAMPORTS;
const fmt = (v: number): string => (v >= 1 ? v.toFixed(2) : v >= 0.001 ? v.toFixed(4) : v.toExponential(1));
export const short = (a: string): string => `${a.slice(0, 4)}…${a.slice(-4)}`;

const KIND_COLOR: Record<LinkNode["kind"], string> = {
  wallet: "#3987e5",
  hub: "#c98500",
  cex: "#8957e5",
  mixer: "#d95926",
  service: "#4d5661",
};

/**
 * Что означает каждый тип и что с ним делать. Легенда без этого
 * объясняет цвет, но не решение: «хаб» как слово ничего не говорит,
 * а «свёрнут автопорогом, часто это кошелёк команды» — говорит.
 */
export const KIND_HINT: Record<LinkNode["kind"], string> = {
  wallet: "Обычный адрес. Обход идёт через него дальше.",
  hub: "Контрагентов больше порога, поэтому свёрнут автоматически. Порог часто ошибочно ловит активные кошельки команды — такие узлы стоит раскрывать вручную.",
  cex: "Биржа. Движения внутри неё не попадают в блокчейн, цепочка обрывается здесь физически.",
  mixer: "Миксер. След обрывается здесь.",
  service: "Роутер, комиссия или tip из списка исключений. В связях не участвует.",
};

export const KIND_LABEL: Record<LinkNode["kind"], string> = {
  wallet: "кошелёк",
  hub: "хаб (превышен порог)",
  cex: "биржа",
  mixer: "миксер",
  service: "сервисный адрес",
};

export interface GraphView {
  hiddenCount: number;
  trimmedCount: number;
  bundledCount: number;
  visibleCount: number;
  route: ShapedEdge[];
  nodes: ShapedNode[];
}

export function LinkGraph({
  root, nodes, edges, originPath, highlightOrigin, dustLamports, maxVisible, showDust,
  creators, holdings, seen, onlyCreators, onlyHolders, focus, lanes, valuableOnly, richSol,
  bundleParallel, expanded, onToggleExpand, onSelectNode, onSelectEdge, onView,
}: {
  root: string;
  nodes: LinkNode[];
  edges: LinkEdge[];
  originPath: string[];
  highlightOrigin: boolean;
  dustLamports: number;
  maxVisible: number;
  showDust: boolean;
  /** Адрес -> сколько токенов он создал. */
  creators: Record<string, { tokens: number; migrated: number }>;
  /** Адрес -> сколько разных токенов лежит на балансе. */
  holdings: Record<string, { mint_count: number; sol_lamports: string }>;
  /** Адреса, карточку которых уже открывали. */
  seen: Record<string, { seen_count: number; last_at: string }>;
  onlyCreators: boolean;
  onlyHolders: boolean;
  focus: boolean;
  lanes: boolean;
  /** Показать только ценные кошельки, связи — через число прослоек. */
  valuableOnly: boolean;
  /** Порог «крупного остатка», SOL. */
  richSol: number;
  bundleParallel: boolean;
  expanded: Set<string>;
  onToggleExpand: (id: string) => void;
  onSelectNode: (address: string | null) => void;
  onSelectEdge: (edge: ShapedEdge | null) => void;
  onView: (view: GraphView) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const cyRef = useRef<cytoscape.Core | null>(null);
  const [hover, setHover] = useState<
    { x: number; y: number; title: string; rows: [string, string][] } | null
  >(null);
  /** Наведение на легенду — временная подсветка, клик — закреплённая. */
  const [peek, setPeek] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const spotlight = peek ?? pinned;

  // Режим «только создатели» — это не фильтр графа, а смена вопроса:
  // не «как шли деньги», а «кто из участников запускал токены». Поэтому
  // в снимок отдаются лишь такие узлы плюс сам стартовый адрес, и связи
  // между ними считаются заново.
  const visibleNodes = useMemo(
    () => nodes.filter((n) => {
      if (n.address === root) return true;
      if (onlyCreators && (creators[n.address]?.tokens ?? 0) === 0) return false;
      if (onlyHolders && (holdings[n.address]?.mint_count ?? 0) === 0) return false;
      return true;
    }),
    [nodes, onlyCreators, onlyHolders, creators, holdings, root],
  );

  // Карта ценных — отдельный вопрос к тем же данным, поэтому граф
  // сжимается до ответа на него ещё до раскладки: всё остальное
  // (полосы, подсветка, сворачивание) работает дальше как обычно.
  const source = useMemo(() => {
    if (!valuableOnly) return { nodes: visibleNodes, edges };
    const opts = {
      richLamports: richSol * LAMPORTS,
      holderLamports: (richSol / 10) * LAMPORTS,
      holdings,
      creators,
    };
    const keep = new Set<string>([root]);
    for (const n of visibleNodes) if (isValuable(n.address, opts)) keep.add(n.address);
    return condenseToValuable(root, visibleNodes, edges, keep);
  }, [valuableOnly, visibleNodes, edges, holdings, creators, richSol, root]);

  const shaped = useMemo(
    () => shapeGraph(root, source.nodes, source.edges, {
      dustLamports, maxVisible, showDust, bundleParallel, expanded, lanes, focus,
      creators: Object.fromEntries(Object.entries(creators).map(([k, v]) => [k, v.tokens])),
      holders: Object.fromEntries(Object.entries(holdings).map(([k, v]) => [k, v.mint_count])),
    }),
    [root, source, dustLamports, maxVisible, showDust, bundleParallel, expanded, lanes, focus, creators, holdings],
  );

  // Сколько узлов каждого типа на схеме. Без этого наведение на пункт,
  // которого здесь нет, выглядит как сломанная подсветка: всё гаснет,
  // и ничего не загорается.
  const counts = useMemo(() => {
    const acc: Record<string, number> = {};
    const bump = (k: string): void => { acc[k] = (acc[k] ?? 0) + 1; };
    for (const n of shaped.nodes) {
      if (n.kind === "bundle") bump("bundle");
      if (n.kind === "group" || n.kind === "transit") bump("collapsed");
      if (n.kind !== "real") continue;
      if (n.node) bump(n.node.kind);
      if (n.address === root) bump("root");
      if (n.node?.watched) bump("watched");
      if (n.address && (creators[n.address]?.tokens ?? 0) > 0) bump("creator");
      if (n.address && (holdings[n.address]?.mint_count ?? 0) > 0) bump("holder");
      if (n.address && Number(holdings[n.address]?.sol_lamports ?? 0) / LAMPORTS >= richSol) bump("rich");
      if (n.address && originPath.includes(n.address)) bump("origin");
      if (n.address && seen[n.address]) bump("seen");
      else if (n.address) bump("unseen");
    }
    return acc;
  }, [shaped, creators, holdings, seen, originPath, root, richSol]);

  useEffect(() => {
    onView({
      hiddenCount: shaped.hiddenCount,
      trimmedCount: shaped.trimmedCount,
      bundledCount: shaped.bundledCount,
      visibleCount: shaped.nodes.filter((n) => n.kind === "real").length,
      route: shaped.route,
      nodes: shaped.nodes,
    });
  }, [shaped, onView]);

  useEffect(() => {
    if (!ref.current || shaped.nodes.length === 0) return;

    const maxSol = Math.max(...shaped.edges.map((e) => sol(e.lamports)), 1e-9);
    const width = (v: number): number => 1 + Math.sqrt(v / maxSol) * 9;

    // Подписи ставим только на крупных переводах. Двести подписей на
    // холсте — это не информация, а шум: они налезают друг на друга и
    // делают нечитаемым и сами стрелки. Остальные суммы доступны по
    // наведению и в таблице хронологии.
    const layerOf = new Map(shaped.nodes.map((n) => [n.id, n.layer]));

    const LABELLED = 12;
    const bigEnough = new Set(
      [...shaped.edges]
        .sort((a, b) => sol(b.lamports) - sol(a.lamports))
        .slice(0, LABELLED)
        .map((e) => e.id),
    );
    const originSet = new Set(highlightOrigin ? originPath : []);
    const originEdges = new Set<string>();
    if (highlightOrigin) {
      for (let i = 0; i < originPath.length - 1; i++) {
        originEdges.add(`${originPath[i + 1]}->${originPath[i]}`);
      }
    }

    const cy: cytoscape.Core = cytoscape({
      container: ref.current,
      elements: [
        // Полосы — compound-узлы: рамка с подписью, внутри которой
        // лежат узлы своей роли. Без них схема читается как одна куча,
        // где агрегатор визуально неотличим от одноразовой пыли.
        ...(lanes
          ? shaped.lanes.map((l) => ({
              data: { id: `lane:${l.id}`, label: l.title, shape: "lane" },
            }))
          : []),
        ...shaped.nodes.map((n) => ({
          data: {
            id: n.id,
            ...(lanes ? { parent: `lane:${n.lane}` } : {}),
            shape: n.kind,
            kind: n.node?.kind ?? "wallet",
            root: n.address === root,
            watched: n.node?.watched ?? false,
            collapsed: n.node ? !n.node.expanded && n.node.kind !== "wallet" : false,
            onOrigin: n.address !== null && originSet.has(n.address),
            count: n.count,
            creatorTokens: n.address ? creators[n.address]?.tokens ?? 0 : 0,
            heldMints: n.address ? holdings[n.address]?.mint_count ?? 0 : 0,
            solBalance: n.address ? Number(holdings[n.address]?.sol_lamports ?? 0) / LAMPORTS : 0,
            seen: n.address ? seen[n.address] !== undefined : false,
            rich: n.address
              ? Number(holdings[n.address]?.sol_lamports ?? 0) / LAMPORTS >= richSol
              : false,
            checked: n.address ? holdings[n.address] !== undefined : false,
            label:
              n.kind === "real"
                ? [
                    n.address && (creators[n.address]?.tokens ?? 0) > 0
                      ? `★${creators[n.address]!.tokens}`
                      : "",
                    n.address && (holdings[n.address]?.mint_count ?? 0) > 0
                      ? `●${holdings[n.address]!.mint_count}`
                      : "",
                    n.address
                      && Number(holdings[n.address]?.sol_lamports ?? 0) / LAMPORTS >= richSol
                      ? `${fmt(Number(holdings[n.address]!.sol_lamports) / LAMPORTS)}◎`
                      : "",
                    n.address && seen[n.address] ? "✓" : "",
                    n.node?.label ?? short(n.id),
                  ].filter(Boolean).join(" ")
                : n.kind === "bundle"
                  ? `${n.count} одинаковых\n${fmt((n.bundleWeight ?? 0) / LAMPORTS)} SOL`
                  // Свёрнутые подписываем суммой, а не составом: сколько
                  // адресов скрыто — второстепенно, сколько через них
                  // прошло денег — нет.
                  : `${fmt(Number(n.sumLamports ?? 0n) / LAMPORTS)}\n⋯${n.count}`,
            bundleKind: n.bundleKind ?? null,
            sumSol: Number(n.sumLamports ?? 0n) / LAMPORTS,
            size:
              n.kind === "real"
                ? 18 + Math.min(18, Math.sqrt(sol(n.node?.in_lamports ?? "0") + sol(n.node?.out_lamports ?? "0")) * 3)
                : 22,
          },
          position: { x: n.x, y: n.y },
        })),
        ...shaped.edges.map((e) => ({
          data: {
            id: e.id,
            source: e.source,
            target: e.target,
            w: width(sol(e.lamports)),
            sol: sol(e.lamports),
            transfers: e.transfers,
            seq: e.seq,
            onOrigin: originEdges.has(e.id),
            major: bigEnough.has(e.id),
            // Связь через несколько уровней идёт длинной шиной через
            // весь холст. Это настоящая связь, но структуру уровней она
            // ломает, поэтому рисуется пунктиром и тише.
            span: Math.abs((layerOf.get(e.target) ?? 0) - (layerOf.get(e.source) ?? 0)),
            label: bigEnough.has(e.id) ? `${fmt(sol(e.lamports))} SOL` : "",
          },
        })),
      ],
      style: [
        {
          selector: 'node[shape = "lane"]',
          style: {
            shape: "round-rectangle",
            "background-color": "#161b22",
            "background-opacity": 0.5,
            "border-width": 1,
            "border-color": "#30363d",
            "border-style": "solid",
            label: "data(label)",
            "font-size": 11,
            "font-family": "var(--mono)",
            color: "#768390",
            "text-valign": "top",
            "text-halign": "center",
            "text-margin-y": -8,
            padding: "22px",
            events: "no",
          },
        },
        {
          selector: 'node[shape != "lane"]',
          style: {
            "background-color": (el: cytoscape.NodeSingular) =>
              el.data("shape") === "real"
                ? KIND_COLOR[el.data("kind") as LinkNode["kind"]] ?? KIND_COLOR.wallet
                : el.data("shape") === "bundle"
                  ? KIND_COLOR[el.data("bundleKind") as LinkNode["kind"]] ?? KIND_COLOR.wallet
                  // Свёрнутое — ровный серый: это фон схемы, а не её
                  // содержание, и цветом оно внимание отбирать не должно.
                  : "#39424e",
            // Пучок — это по-прежнему кошельки, поэтому он держит цвет
            // своего типа, но иной формой говорит «здесь их несколько».
            // Ромб — создатель токенов. Форма, а не цвет: цвет уже занят
            // типом узла, а «создавал запуски» — независимый признак,
            // который должен читаться поверх любого типа.
            shape: (el: cytoscape.NodeSingular) =>
              el.data("shape") === "bundle" ? "round-hexagon"
                : el.data("shape") !== "real" ? "round-rectangle"
                : Number(el.data("creatorTokens")) > 0 ? "diamond"
                : "ellipse",
            "border-width": (el: cytoscape.NodeSingular) => (el.data("root") ? 3 : 2),
            "border-color": (el: cytoscape.NodeSingular) =>
              el.data("root") ? "#e6edf3"
                : el.data("watched") ? "#c98500"
                // Токены на балансе — тонкая бирюзовая рамка: признак
                // независимый от типа, поэтому кодируется обводкой.
                // Крупный остаток важнее прочих пометок: это прямой
                // ответ на вопрос «где деньги», поэтому он и забирает
                // обводку, если совпал с другими признаками.
                : el.data("rich") ? "#e3b341"
                : Number(el.data("heldMints")) > 0 ? "#2bb2a8"
                : el.data("shape") === "real" ? "#161b22" : "#768390",
            "border-style": (el: cytoscape.NodeSingular) =>
              el.data("shape") === "real" ? (el.data("collapsed") ? "dashed" : "solid") : "dotted",
            width: (el: cytoscape.NodeSingular) =>
              el.data("shape") === "real"
                ? el.data("size") * (Number(el.data("creatorTokens")) > 0 ? 1.5 : 1)
                : el.data("shape") === "bundle" ? 130
                : 62,
            height: (el: cytoscape.NodeSingular) =>
              el.data("shape") === "real"
                ? el.data("size") * (Number(el.data("creatorTokens")) > 0 ? 1.5 : 1)
                : el.data("shape") === "bundle" ? 40
                : 62,
            label: "data(label)",
            "font-size": (el: cytoscape.NodeSingular) =>
              el.data("shape") === "real" || el.data("shape") === "bundle" ? 10 : 9,
            "font-family": "var(--mono)",
            color: (el: cytoscape.NodeSingular) =>
              el.data("shape") === "real" ? "#adbac7" : "#c5ced9",
            "text-valign": (el: cytoscape.NodeSingular) =>
              el.data("shape") === "real" || el.data("shape") === "bundle" ? "bottom" : "center",
            "text-wrap": "wrap",
            "text-margin-y": (el: cytoscape.NodeSingular) => (el.data("shape") === "real" ? 5 : 0),
            "text-background-color": "#0d1117",
            "text-background-opacity": (el: cytoscape.NodeSingular) =>
              el.data("shape") === "real" ? 0.75 : 0,
            "text-background-padding": "2px",
            "text-background-shape": "roundrectangle",
          },
        },
        {
          selector: "edge",
          style: {
            "line-color": "#305c96",
            "target-arrow-color": "#305c96",
            "target-arrow-shape": "triangle",
            "arrow-scale": (el: cytoscape.EdgeSingular) => (el.data("major") ? 1.1 : 0.7),
            width: "data(w)",
            // Ортогональные сегменты вместо дуг: на слоистой схеме
            // они читаются как трубы, а дуги — как клубок.
            "curve-style": "taxi",
            // Поток идёт снизу вверх: стрелка сначала поднимается на
            // свой уровень, потом сдвигается вбок. Так переход между
            // уровнями читается как ступень, а не как диагональ.
            "taxi-direction": "upward",
            "taxi-turn": 40,
            "taxi-turn-min-distance": 12,
            // Мелкие связи нужны как контекст, но спорить за внимание с
            // крупными они не должны — отсюда разная прозрачность.
            opacity: (el: cytoscape.EdgeSingular) => (el.data("major") ? 0.9 : 0.35),
            label: "data(label)",
            "font-size": 9,
            "font-family": "var(--mono)",
            color: "#adbac7",
            "text-background-color": "#0d1117",
            "text-background-opacity": 0.85,
            "text-background-padding": "2px",
            "text-rotation": "none",
          },
        },
        {
          selector: "node[?onOrigin]",
          style: { "border-color": "#199e70", "border-width": 3 },
        },
        {
          selector: "edge[?onOrigin]",
          style: { "line-color": "#199e70", "target-arrow-color": "#199e70", opacity: 1 },
        },
        {
          selector: ".selected",
          style: { "line-color": "#c98500", "target-arrow-color": "#c98500", opacity: 1 },
        },
        {
          selector: "edge.show-label",
          style: {
            label: (el: cytoscape.EdgeSingular) =>
              `${el.data("seq")}. ${fmt(Number(el.data("sol")))} SOL`,
            "font-size": 10,
            color: "#e6edf3",
            "z-index": 120,
          },
        },
        {
          // Просмотренное не прячем, но приглушаем: взгляд должен
          // цепляться за то, что ещё не разобрано, а не перебирать
          // заново уже изученное.
          selector: 'node[?seen][shape = "real"]',
          style: { "background-opacity": 0.45, "border-opacity": 0.5 },
        },
        {
          selector: "node[?rich]",
          style: {
            "underlay-color": "#e3b341",
            "underlay-opacity": 0.22,
            "underlay-padding": 9,
            "underlay-shape": "ellipse",
          },
        },
        { selector: "node.dim", style: { opacity: 0.2 } },
        { selector: "edge.dim", style: { opacity: 0.08 } },
        // Подсветка по легенде: гасим остальное, а найденное отмечаем
        // ореолом. Менять цвет узла нельзя — он и есть то, что мы
        // показываем, а обводки при отдалённом масштабе не видно:
        // узел на экране меньше десяти пикселей, и лишние два пикселя
        // рамки теряются. Ореол же растёт наружу и читается всегда.
        { selector: "node.faded", style: { opacity: 0.1 } },
        { selector: "edge.faded", style: { opacity: 0.04 } },
        {
          selector: "node.spot",
          style: {
            "underlay-color": "#e6edf3",
            "underlay-opacity": 0.45,
            "underlay-padding": 14,
            "underlay-shape": "ellipse",
            "border-color": "#e6edf3",
            "border-width": 3,
            "border-style": "solid",
            "z-index": 100,
          },
        },
        {
          selector: "edge.spot",
          style: { "line-color": "#e6edf3", "target-arrow-color": "#e6edf3", opacity: 1, "z-index": 99 },
        },
      ],
      // Позиции посчитаны заранее — алгоритму раскладки здесь делать
      // нечего, порядок задаётся хронологией переводов.
      layout: { name: "preset", fit: true, padding: PAD },
      wheelSensitivity: 0.2,
    });

    const at = (evt: cytoscape.EventObject): { x: number; y: number } => {
      const pos = evt.renderedPosition ?? { x: 0, y: 0 };
      const box = ref.current?.getBoundingClientRect();
      return { x: (box?.left ?? 0) + pos.x, y: (box?.top ?? 0) + pos.y };
    };

    // Наведение на узел раскрывает суммы именно его связей: так подписи
    // появляются там, куда человек уже смотрит, и только они.
    cy.on("mouseover", "node", (evt) => {
      cy.edges().removeClass("show-label");
      evt.target.connectedEdges().addClass("show-label");
    });
    cy.on("mouseout", "node", () => cy.edges().removeClass("show-label"));

    cy.on("mousemove", "node", (evt) => {
      const d = evt.target.data() as Record<string, unknown>;
      const id = String(evt.target.id());
      const s = shaped.nodes.find((n) => n.id === id);
      if (!s) return;
      const rows: [string, string][] =
        s.kind === "real" && s.node
          ? [
              ["тип", KIND_LABEL[s.node.kind]],
              ["получено", `${fmt(sol(s.node.in_lamports))} SOL`],
              ["отправлено", `${fmt(sol(s.node.out_lamports))} SOL`],
              ["контрагентов", String(s.node.degree)],
              ...(holdings[s.node.address]
                ? ([[
                    "токенов на балансе",
                    `${holdings[s.node.address]!.mint_count}, SOL ${(Number(holdings[s.node.address]!.sol_lamports) / LAMPORTS).toFixed(4)}`,
                  ]] as [string, string][])
                : ([["токены на балансе", "не проверялись"]] as [string, string][])),
              ...(creators[s.node.address]
                ? ([["создал токенов", `${creators[s.node.address]!.tokens} (мигрировало ${creators[s.node.address]!.migrated})`]] as [string, string][])
                : []),
              ...(s.node.stop_reason ? ([["остановка", s.node.stop_reason]] as [string, string][]) : []),
            ]
          : s.kind === "bundle"
            ? [
                ["одинаковых адресов", String(s.count)],
                ["всего", `${fmt((s.bundleWeight ?? 0) / LAMPORTS)} SOL`],
                ["почему вместе", "совпадают отправители и получатели"],
                ["клик", "разложить по одному"],
              ]
            : [
                ["свёрнуто адресов", String(s.count)],
                ["клик", "раскрыть"],
              ];
      setHover({ ...at(evt), title: s.kind === "real" ? short(id) : String(d["label"]), rows });
    });

    cy.on("mousemove", "edge", (evt) => {
      const d = evt.target.data() as Record<string, unknown>;
      setHover({
        ...at(evt),
        title: `Шаг ${d["seq"]}`,
        rows: [
          ["сумма", `${fmt(Number(d["sol"]))} SOL`],
          ["переводов", String(d["transfers"])],
        ],
      });
    });
    cy.on("mouseout", "node, edge", () => setHover(null));

    cy.on("tap", "node", (evt) => {
      const id = String(evt.target.id());
      const s = shaped.nodes.find((n) => n.id === id);
      if (s && s.kind !== "real") {
        onToggleExpand(id);
        return;
      }
      cy.elements().removeClass("selected dim");
      cy.elements().difference(evt.target.closedNeighborhood()).addClass("dim");
      onSelectNode(id);
      onSelectEdge(null);
    });

    cy.on("tap", "edge", (evt) => {
      cy.elements().removeClass("selected dim");
      evt.target.addClass("selected");
      cy.elements().difference(evt.target.connectedNodes().union(evt.target)).addClass("dim");
      onSelectEdge(shaped.edges.find((e) => e.id === String(evt.target.id())) ?? null);
      onSelectNode(null);
    });

    cy.on("tap", (evt) => {
      if (evt.target === cy) {
        cy.elements().removeClass("selected dim");
        onSelectNode(null);
        onSelectEdge(null);
      }
    });

    // Высота под форму схемы: цепочка из шести адресов не должна
    // растягиваться на весь экран, а широкий веер — обрезаться.
    const el = ref.current;
    const bb = cy.elements().boundingBox();
    if (el && bb.h > 0) {
      el.style.height = `${Math.round(Math.min(760, Math.max(280, bb.h + PAD * 2)))}px`;
      cy.resize();
    }
    cy.fit(undefined, PAD);
    if (cy.zoom() > 1.3) {
      cy.zoom(1.3);
      cy.center();
    }

    // На сильном отдалении подписи превращаются в серую рябь и мешают
    // видеть структуру. Ниже порога показываем только форму и цвет.
    const applyZoom = (): void => {
      const tiny = cy.zoom() < 0.45;
      cy.nodes().style("text-opacity", tiny ? 0 : 1);
      cy.edges().style("text-opacity", tiny ? 0 : 1);
    };
    cy.on("zoom", applyZoom);
    applyZoom();

    cyRef.current = cy;
    return () => {
      cyRef.current = null;
      cy.destroy();
    };
  }, [shaped, root, originPath, highlightOrigin, onToggleExpand, onSelectNode, onSelectEdge]);

  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;

    cy.elements().removeClass("faded spot");
    if (!spotlight) return;

    const match = cy.nodes().filter((el) => {
      const d = (k: string): unknown => el.data(k);
      switch (spotlight) {
        case "root": return Boolean(d("root"));
        case "watched": return Boolean(d("watched"));
        case "creator": return Number(d("creatorTokens")) > 0;
        case "holder": return Number(d("heldMints")) > 0;
        case "rich": return Boolean(d("rich"));
        case "seen": return Boolean(d("seen"));
        case "unseen": return d("shape") === "real" && !d("seen");
        case "bundle": return d("shape") === "bundle";
        case "collapsed": return d("shape") === "group" || d("shape") === "transit";
        case "origin": return Boolean(d("onOrigin"));
        default: return d("shape") === "real" && d("kind") === spotlight;
      }
    });

    if (match.length === 0) return;

    const keep = match.union(match.connectedEdges());
    // Рамки полос не гасим: они держат структуру схемы, и без них
    // подсвеченные узлы повисают в пустоте без понятного контекста.
    cy.elements()
      .difference(keep)
      .filter((el) => el.data("shape") !== "lane")
      .addClass("faded");
    match.addClass("spot");
    match.connectedEdges().addClass("spot");
  }, [spotlight, shaped]);

  if (shaped.nodes.length === 0) {
    return <p className="muted">Переводов пока не найдено.</p>;
  }

  return (
    <>
      <div
        ref={ref}
        style={{ height: 560, background: "var(--surface-0)", borderRadius: "var(--radius-sm)" }}
      />
      <div className="legend" style={{ marginTop: 12 }}>
        {LEGEND.map((item) => (
          <button
            key={item.id}
            className="item legend-btn"
            aria-pressed={pinned === item.id}
            disabled={(counts[item.id] ?? 0) === 0}
            title={
              (counts[item.id] ?? 0) === 0
                ? `${item.hint}\n\nНа этой схеме таких нет.`
                : item.hint
            }
            onMouseEnter={() => setPeek(item.id)}
            onMouseLeave={() => setPeek(null)}
            onClick={() => setPinned((p) => (p === item.id ? null : item.id))}
          >
            <span className="swatch" style={item.swatch} />
            {item.label}
            <b style={{ marginLeft: 4, fontVariantNumeric: "tabular-nums" }}>
              {counts[item.id] ?? 0}
            </b>
          </button>
        ))}
        {pinned && (
          <button className="item legend-btn" onClick={() => setPinned(null)}>
            сбросить подсветку
          </button>
        )}
      </div>
      <p className="mono-sm muted" style={{ marginTop: 6 }}>
        Наведи на пункт легенды — этот тип подсветится на схеме; клик закрепит подсветку.
        Деньги текут снизу вверх: внизу то, откуда они пришли, выше — первый круг
        получателей, второй и так далее. Цифра на стрелке — порядковый номер перевода
        во времени.
      </p>
      {hover && (
        <div className="tooltip" style={{ left: hover.x + 14, top: hover.y + 14 }}>
          <div className="t-title">{hover.title}</div>
          {hover.rows.map(([k, v]) => (
            <div className="t-row" key={k}>
              <span>{k}</span>
              <b>{v}</b>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

interface LegendItem {
  id: string;
  label: string;
  hint: string;
  swatch: React.CSSProperties;
}

const LEGEND: LegendItem[] = [
  ...(Object.keys(KIND_COLOR) as LinkNode["kind"][]).map((k) => ({
    id: k,
    label: KIND_LABEL[k],
    hint: KIND_HINT[k],
    swatch: { background: KIND_COLOR[k] } as React.CSSProperties,
  })),
  {
    id: "creator",
    label: "★ создатель токенов",
    hint: "За адресом числятся запуски токенов. Число в подписи — сколько. Самый ценный тип узла: вокруг него собирается команда.",
    swatch: { background: "#3987e5", clipPath: "polygon(50% 0%, 61% 35%, 98% 35%, 68% 57%, 79% 91%, 50% 70%, 21% 91%, 32% 57%, 2% 35%, 39% 35%)" },
  },
  {
    id: "rich",
    label: "◎ крупный остаток",
    hint: "На адресе лежит заметная сумма SOL. Самый прямой ответ на вопрос «где деньги»: такой кошелёк не проходной, он конечный. Порог задаётся над схемой.",
    swatch: { background: "transparent", border: "2px solid #e3b341" },
  },
  {
    id: "holder",
    label: "● токены на балансе",
    hint: "На адресе лежат токены прямо сейчас. Число в подписи — сколько разных. Признак появляется только после проверки балансов: она стоит трёх запросов на адрес, поэтому делается по кнопке.",
    swatch: { background: "transparent", border: "2px solid #2bb2a8" },
  },
  {
    id: "unseen",
    label: "ещё не смотрели",
    hint: "Карточку этого адреса ещё не открывали. Подсветите этот пункт, чтобы увидеть, что осталось разобрать.",
    swatch: { background: "#3987e5" },
  },
  {
    id: "seen",
    label: "✓ уже смотрели",
    hint: "Карточку открывали раньше — возможно, в другом обходе. Такие узлы приглушены, чтобы взгляд цеплялся за неразобранное.",
    swatch: { background: "#3987e5", opacity: 0.45 },
  },
  {
    id: "root",
    label: "стартовый адрес",
    hint: "С него начали обход.",
    swatch: { background: "transparent", border: "2px solid #e6edf3" },
  },
  {
    id: "watched",
    label: "в наблюдении",
    hint: "Добавлен в список наблюдения. Такие узлы никогда не сворачиваются и не объединяются в пучки.",
    swatch: { background: "transparent", border: "2px solid #c98500" },
  },
  {
    id: "origin",
    label: "путь происхождения денег",
    hint: "Путь назад по переводам от стартового адреса до самого раннего узла. Включается кнопкой «откуда пришли деньги».",
    swatch: { background: "transparent", border: "2px solid #199e70" },
  },
  {
    id: "collapsed",
    label: "◇ свёрнуто",
    hint: "Серый ромб: мелкие одноразовые адреса или транзитные прокладки. Внутри — сколько SOL через них прошло, под ним — сколько адресов скрыто. Клик раскрывает.",
    swatch: { background: "#39424e", transform: "rotate(45deg)" },
  },
  {
    id: "bundle",
    label: "▣ пучок одинаковых",
    hint: "Адреса с совпадающими отправителями и получателями. По отдельности неразличимы, поэтому сведены в один узел.",
    swatch: { background: "#3987e5", borderRadius: 3 },
  },
];

const plural = (n: number): string => {
  const d = n % 10;
  const h = n % 100;
  if (d === 1 && h !== 11) return "а";
  if (d >= 2 && d <= 4 && (h < 12 || h > 14)) return "и";
  return "ок";
};
