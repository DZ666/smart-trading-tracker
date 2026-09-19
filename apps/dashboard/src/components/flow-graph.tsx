"use client";

import { useEffect, useRef, useState } from "react";
import cytoscape from "cytoscape";
import { Term } from "./term";

export interface GraphNode {
  address: string;
  role: string | null;
  cluster_id: string | null;
  label: string | null;
  is_excluded: boolean;
  in_sol: string;
  out_sol: string;
}
export interface GraphEdge {
  src: string;
  dst: string;
  sol: string;
  transfers: number;
  first_at: string;
  last_at: string;
}

const LAMPORTS = 1e9;
/** Поля вокруг графа: и отступ раскладки, и запас под подписи узлов. */
const PAD = 40;
/** Потолок масштаба: дальше подписи перевешивают сами узлы. */
const MAX_ZOOM = 1.4;
const sol = (v: string): number => Number(v) / LAMPORTS;
const fmt = (v: number): string => (v >= 1 ? v.toFixed(2) : v.toFixed(4));

/**
 * Цвета ролей. Их ровно три плюс серый — не из экономии, а по
 * результату проверки палитры: на графе рядом может оказаться любая
 * пара узлов, а в таком режиме безопасно различимы только первые три
 * слота. Четвёртой роли цвет не нужен: «органика» это отсутствие роли.
 */
const ROLE_COLOR: Record<string, string> = {
  dev: "#d95926",
  bundler: "#3987e5",
  sniper: "#199e70",
  organic: "#768390",
};

export function FlowGraph({
  nodes, edges, members, onSelectEdge,
}: {
  nodes: GraphNode[];
  edges: GraphEdge[];
  members: Set<string>;
  onSelectEdge: (edge: GraphEdge | null) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ x: number; y: number; title: string; rows: [string, string][] } | null>(null);

  useEffect(() => {
    if (!ref.current || nodes.length === 0) return;

    const amounts = edges.map((e) => sol(e.sol));
    const maxSol = Math.max(...amounts, 1e-9);
    // Толщина по корню от суммы: линейная шкала на таких данных даёт
    // одно толстое ребро и волоски вместо остальных.
    const width = (v: number): number => 1 + Math.sqrt(v / maxSol) * 9;

    const cy = cytoscape({
      container: ref.current,
      elements: [
        ...nodes.map((n) => ({
          data: {
            id: n.address,
            role: n.role ?? "organic",
            member: members.has(n.address),
            service: n.is_excluded,
            label: n.label,
            short: n.label ?? `${n.address.slice(0, 4)}…${n.address.slice(-4)}`,
            size: 14 + Math.min(16, Math.sqrt(sol(n.in_sol) + sol(n.out_sol))),
            inSol: sol(n.in_sol),
            outSol: sol(n.out_sol),
          },
        })),
        ...edges.map((e) => ({
          data: {
            id: `${e.src}->${e.dst}`,
            source: e.src,
            target: e.dst,
            w: width(sol(e.sol)),
            sol: sol(e.sol),
            transfers: e.transfers,
            firstAt: e.first_at,
            lastAt: e.last_at,
          },
        })),
      ],
      style: [
        {
          selector: "node",
          style: {
            "background-color": (el: cytoscape.NodeSingular) =>
              el.data("service") ? "#30363d" : ROLE_COLOR[el.data("role") as string] ?? ROLE_COLOR["organic"]!,
            // Кольцо цвета поверхности — обязательный зазор между
            // перекрывающимися марками. Сплошное белое поверх него
            // отмечает своих, пунктир — сервисные адреса: разные типы
            // узлов различаются формой обводки, а не ещё одним цветом.
            "border-width": 2,
            "border-color": (el: cytoscape.NodeSingular) =>
              el.data("member") ? "#e6edf3" : el.data("service") ? "#768390" : "#161b22",
            "border-style": (el: cytoscape.NodeSingular) => (el.data("service") ? "dashed" : "solid"),
            width: "data(size)",
            height: "data(size)",
            label: "data(short)",
            "font-size": 10,
            "font-family": "var(--mono)",
            color: "#adbac7",
            "text-valign": "bottom",
            "text-margin-y": 5,
            "text-background-color": "#0d1117",
            "text-background-opacity": 0.75,
            "text-background-padding": "2px",
            "text-background-shape": "roundrectangle",
          },
        },
        {
          selector: "edge",
          style: {
            "line-color": "#256abf",
            "target-arrow-color": "#256abf",
            "target-arrow-shape": "triangle",
            "arrow-scale": 0.9,
            width: "data(w)",
            "curve-style": "bezier",
            "control-point-step-size": 50,
            opacity: 0.6,
          },
        },
        {
          selector: "edge.selected",
          style: { "line-color": "#c98500", "target-arrow-color": "#c98500", opacity: 1 },
        },
        { selector: "node.dim", style: { opacity: 0.25 } },
        { selector: "edge.dim", style: { opacity: 0.12 } },
      ],
      // Слоями по направлению переводов, а не облаком: у денег есть
      // источник и получатель, и раскладка должна это показывать.
      // Корни — адреса, в которые внутри выборки никто не переводит.
      //
      // На больших графах слои вырождаются в бесполезную лапшу, поэтому
      // от нескольких десятков узлов переходим к силовой раскладке:
      // там важнее увидеть сгустки, чем проследить цепочку.
      layout: nodes.length <= 60
        ? {
            name: "breadthfirst",
            directed: true,
            circle: false,
            grid: false,
            spacingFactor: 1.1,
            avoidOverlap: true,
            animate: false,
            fit: true,
            padding: PAD,
            roots: nodes
              .filter((n) => !edges.some((e) => e.dst === n.address))
              .map((n) => n.address),
          }
        : {
            name: "cose",
            animate: false,
            fit: true,
            padding: PAD,
            nodeRepulsion: () => 16000,
            idealEdgeLength: () => 90,
          },
      wheelSensitivity: 0.2,
    });

    cy.on("mousemove", "node", (evt) => {
      const d = evt.target.data() as Record<string, unknown>;
      const pos = evt.renderedPosition ?? { x: 0, y: 0 };
      const box = ref.current?.getBoundingClientRect();
      setHover({
        x: (box?.left ?? 0) + pos.x,
        y: (box?.top ?? 0) + pos.y,
        title: `${String(evt.target.id()).slice(0, 16)}…`,
        rows: [
          ["роль", String(d["role"])],
          ["в кластере", d["member"] ? "да" : "нет"],
          ["получено", `${fmt(Number(d["inSol"]))} SOL`],
          ["отправлено", `${fmt(Number(d["outSol"]))} SOL`],
          ...(d["label"] ? ([["метка", String(d["label"])]] as [string, string][]) : []),
        ],
      });
    });

    cy.on("mousemove", "edge", (evt) => {
      const d = evt.target.data() as Record<string, unknown>;
      const pos = evt.renderedPosition ?? { x: 0, y: 0 };
      const box = ref.current?.getBoundingClientRect();
      setHover({
        x: (box?.left ?? 0) + pos.x,
        y: (box?.top ?? 0) + pos.y,
        title: "Перевод SOL",
        rows: [
          ["сумма", `${fmt(Number(d["sol"]))} SOL`],
          ["переводов", String(d["transfers"])],
          ["первый", String(d["firstAt"]).slice(0, 19)],
          ["последний", String(d["lastAt"]).slice(0, 19)],
        ],
      });
    });
    cy.on("mouseout", "node, edge", () => setHover(null));

    cy.on("tap", "edge", (evt) => {
      cy.elements().removeClass("selected dim");
      const edge = evt.target;
      edge.addClass("selected");
      const keep = edge.connectedNodes().union(edge);
      cy.elements().difference(keep).addClass("dim");
      const d = edge.data() as Record<string, unknown>;
      onSelectEdge({
        src: String(edge.source().id()),
        dst: String(edge.target().id()),
        sol: String(Math.round(Number(d["sol"]) * LAMPORTS)),
        transfers: Number(d["transfers"]),
        first_at: String(d["firstAt"]),
        last_at: String(d["lastAt"]),
      });
    });

    cy.on("tap", (evt) => {
      if (evt.target === cy) {
        cy.elements().removeClass("selected dim");
        onSelectEdge(null);
      }
    });

    cy.on("tap", "node", (evt) => {
      window.open(`https://solscan.io/account/${evt.target.id()}`, "_blank");
    });

    // Без этого раскладка отрабатывает, но остаётся в углу холста.
    // Плюс панель подгоняется под форму графа: цепочка из шести адресов
    // вытянута в ленту, и фиксированная высота оставляла бы под ней
    // пустую половину экрана, а fit сохраняет пропорции и не растянет.
    const refit = () => {
      const el = ref.current;
      if (el) {
        const bb = cy.elements().boundingBox();
        const inner = el.clientWidth - PAD * 2;
        if (bb.w > 0 && inner > 0) {
          const wanted = (bb.h / bb.w) * inner + PAD * 2;
          el.style.height = `${Math.round(Math.min(520, Math.max(240, wanted)))}px`;
          cy.resize();
        }
      }
      cy.fit(undefined, PAD);
      // Без потолка масштаба разреженный граф раздувается так, что
      // подписи становятся крупнее самих узлов, и читается не структура,
      // а текст. Вписали — и ограничили.
      if (cy.zoom() > MAX_ZOOM) {
        cy.zoom(MAX_ZOOM);
        cy.center();
      }
    };
    cy.on("layoutstop", refit);
    cy.ready(refit);

    return () => cy.destroy();
  }, [nodes, edges, members, onSelectEdge]);

  if (nodes.length === 0) {
    return <p className="muted">Переводов вокруг этого кластера в индексе нет.</p>;
  }

  return (
    <>
      <div ref={ref} style={{ height: 320, background: "var(--surface-0)", borderRadius: "var(--radius-sm)" }} />
      <div className="legend" style={{ marginTop: 12 }}>
        {(["dev", "bundler", "sniper", "organic"] as const).map((role) => (
          <span className="item" key={role}>
            <span className="swatch" style={{ background: ROLE_COLOR[role] }} />
            <Term id={`role.${role}`}>{role === "organic" ? "органика / без роли" : role}</Term>
          </span>
        ))}
        <span className="item">
          <span className="swatch" style={{ background: "transparent", border: "2px solid #e6edf3" }} />
          кошелёк кластера
        </span>
        <span className="item">
          <span className="swatch" style={{ background: "#30363d", border: "1px dashed #768390" }} />
          сервисный адрес
        </span>
        <span className="item">толщина ребра — сумма SOL, стрелка — направление</span>
      </div>
      {hover && (
        <div className="tooltip" style={{ left: hover.x + 14, top: hover.y + 14 }}>
          <div className="t-title">{hover.title}</div>
          {hover.rows.map(([k, v]) => (
            <div className="t-row" key={k}><span>{k}</span><b>{v}</b></div>
          ))}
        </div>
      )}
    </>
  );
}
