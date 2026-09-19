"use client";

import { useEffect, useRef, useState } from "react";
import cytoscape from "cytoscape";
import { Term } from "./term";

interface Node { wallet: string; role: string | null; in_cluster: boolean }
interface Edge { src: string; dst: string; type: string; weight: number }

const PAD = 40;
/** Потолок масштаба: дальше подписи перевешивают сами узлы. */
const MAX_ZOOM = 1.4;

/** Те же цвета ролей, что и на экране потоков: роль узнаётся одинаково везде. */
const ROLE_COLOR: Record<string, string> = {
  dev: "#d95926",
  bundler: "#3987e5",
  sniper: "#199e70",
  organic: "#768390",
};

/**
 * Типы рёбер различаются штрихом, а не четвёртым цветом.
 *
 * Причина не эстетическая: цвет узлов уже занят ролями, а проверка
 * палитры на этой поверхности показала, что безопасно различимы только
 * три категориальных слота при произвольном соседстве. Четыре типа связи
 * поверх трёх ролей цветом не закодировать — поэтому штрих.
 *
 * Стрелка есть только у funding: перевод направлен, а совместный вход,
 * общий депозит на биржу и совпадение отпечатка — отношения взаимные.
 */
const EDGE_STYLE: Record<string, { color: string; dash: number[]; arrow: boolean; title: string }> = {
  funding:     { color: "#3987e5", dash: [],            arrow: true,  title: "перевод SOL" },
  cex_deposit: { color: "#5598e7", dash: [6, 3],        arrow: false, title: "общий депозит на биржу" },
  co_entry:    { color: "#adbac7", dash: [2, 3],        arrow: false, title: "совместный вход в токен" },
  fingerprint: { color: "#57606a", dash: [10, 3, 2, 3], arrow: false, title: "совпадение отпечатка" },
};
const EDGE_FALLBACK = { color: "#57606a", dash: [2, 3], arrow: false, title: "связь" };
const styleOf = (type: string) => EDGE_STYLE[type] ?? EDGE_FALLBACK;

const short = (a: string): string => `${a.slice(0, 4)}…${a.slice(-4)}`;

/**
 * Раздел 12.2 ТЗ: граф — не украшение, а инструмент проверки
 * кластеризации. Ограничение по размеру жёсткое: рисуем только
 * один кластер и соседей на расстоянии 1, иначе браузер умрёт.
 */
export function ClusterGraph({ nodes, edges }: { nodes: Node[]; edges: Edge[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ x: number; y: number; title: string; rows: [string, string][] } | null>(null);

  useEffect(() => {
    if (!ref.current || nodes.length === 0) return;

    const inside = new Set(nodes.map((n) => n.wallet));
    const visible = edges.filter((e) => inside.has(e.src) && inside.has(e.dst));

    const cy = cytoscape({
      container: ref.current,
      elements: [
        ...nodes.map((n) => ({
          data: {
            id: n.wallet,
            role: n.role ?? "organic",
            inCluster: n.in_cluster,
            short: short(n.wallet),
          },
        })),
        ...visible.map((e) => ({
          data: {
            id: `${e.src}-${e.dst}-${e.type}`,
            source: e.src,
            target: e.dst,
            type: e.type,
            weight: e.weight,
          },
        })),
      ],
      style: [
        {
          selector: "node",
          style: {
            "background-color": (el: cytoscape.NodeSingular) =>
              ROLE_COLOR[el.data("role") as string] ?? ROLE_COLOR["organic"]!,
            // Кольцо цвета поверхности — зазор между соседними марками;
            // белое поверх него отмечает членов кластера.
            "border-width": 2,
            "border-color": (el: cytoscape.NodeSingular) => (el.data("inCluster") ? "#e6edf3" : "#161b22"),
            width: 20,
            height: 20,
            label: "data(short)",
            "font-size": 10,
            "font-family": "var(--mono)",
            color: "#adbac7",
            "text-valign": "bottom",
            "text-margin-y": 4,
            "text-background-color": "#0d1117",
            "text-background-opacity": 0.75,
            "text-background-padding": "2px",
            "text-background-shape": "roundrectangle",
            // На сотне узлов подписи превращаются в кашу — показываем их
            // только когда их реально можно прочитать.
            "text-opacity": nodes.length <= 40 ? 1 : 0,
          },
        },
        {
          selector: "edge",
          style: {
            "line-color": EDGE_FALLBACK.color,
            "target-arrow-color": EDGE_FALLBACK.color,
            "target-arrow-shape": "none",
            "arrow-scale": 1.1,
            width: (el: cytoscape.EdgeSingular) => 1 + Math.sqrt(Math.max(0, Number(el.data("weight")))) * 3,
            "curve-style": "bezier",
            opacity: 0.65,
          },
        },
        // По селектору на тип: штрих в cytoscape задаётся массивом, а
        // массив не принимает функцию от ребра.
        ...Object.entries(EDGE_STYLE).map(([type, s]) => ({
          selector: `edge[type = "${type}"]`,
          style: {
            "line-color": s.color,
            "target-arrow-color": s.color,
            "line-style": (s.dash.length ? "dashed" : "solid") as "dashed" | "solid",
            "line-dash-pattern": s.dash,
            "target-arrow-shape": (s.arrow ? "triangle" : "none") as "triangle" | "none",
          },
        })),
        { selector: "node.dim", style: { opacity: 0.2 } },
        { selector: "edge.dim", style: { opacity: 0.08 } },
        { selector: "edge.hot", style: { opacity: 1, width: 3 } },
      ],
      // Силовая раскладка получает размеры панели: она раскладывает узлы
      // сразу в нужном масштабе, и подгонять потом ничего не надо.
      layout: {
        name: "cose",
        animate: false,
        fit: false,
        padding: PAD,
        boundingBox: {
          x1: PAD,
          y1: PAD,
          w: Math.max(200, ref.current.clientWidth - PAD * 2),
          h: Math.max(200, ref.current.clientHeight - PAD * 2),
        },
        nodeRepulsion: () => 12000,
      },
      wheelSensitivity: 0.2,
    });

    const tip = (x: number, y: number, title: string, rows: [string, string][]) => {
      const box = ref.current?.getBoundingClientRect();
      setHover({ x: (box?.left ?? 0) + x, y: (box?.top ?? 0) + y, title, rows });
    };

    cy.on("mousemove", "node", (evt) => {
      const d = evt.target.data() as Record<string, unknown>;
      const pos = evt.renderedPosition ?? { x: 0, y: 0 };
      tip(pos.x, pos.y, `${String(evt.target.id()).slice(0, 16)}…`, [
        ["роль", String(d["role"])],
        ["в кластере", d["inCluster"] ? "да" : "сосед"],
        ["связей", String(evt.target.degree(false))],
      ]);
    });

    cy.on("mousemove", "edge", (evt) => {
      const d = evt.target.data() as Record<string, unknown>;
      const pos = evt.renderedPosition ?? { x: 0, y: 0 };
      tip(pos.x, pos.y, styleOf(String(d["type"])).title, [
        ["тип", String(d["type"])],
        ["вес", Number(d["weight"]).toFixed(2)],
        ["от", short(String(evt.target.source().id()))],
        ["к", short(String(evt.target.target().id()))],
      ]);
    });
    cy.on("mouseout", "node, edge", () => setHover(null));

    // Клик по узлу — его окружение: что именно связало его с кластером.
    cy.on("tap", "node", (evt) => {
      const node = evt.target;
      const keep = node.closedNeighborhood();
      cy.elements().removeClass("dim hot");
      cy.elements().difference(keep).addClass("dim");
      node.connectedEdges().addClass("hot");
    });
    cy.on("tap", (evt) => {
      if (evt.target === cy) cy.elements().removeClass("dim hot");
    });
    cy.on("dbltap", "node", (evt) => {
      window.open(`https://solscan.io/account/${evt.target.id()}`, "_blank");
    });

    // Раскладка уже уложена в размер панели (boundingBox выше), поэтому
    // вписывать нужно только если она всё же вылезла: масштабировать
    // готовый рисунок «под панель» означало бы либо пустые поля, либо
    // подписи крупнее самих узлов.
    const refit = () => {
      const el = ref.current;
      const bb = cy.elements().boundingBox();
      if (!el) return;
      if (bb.w > el.clientWidth || bb.h > el.clientHeight) cy.fit(undefined, PAD);
      else {
        cy.zoom(Math.min(MAX_ZOOM, cy.zoom()));
        cy.center();
      }
    };
    cy.on("layoutstop", refit);
    cy.ready(refit);

    return () => cy.destroy();
  }, [nodes, edges]);

  if (nodes.length === 0) return <p className="muted">нет рёбер для этого кластера</p>;

  return (
    <>
      <div
        ref={ref}
        style={{ height: 420, background: "var(--surface-0)", border: "1px solid var(--border)", borderRadius: "var(--radius-sm)" }}
      />
      <div className="legend" style={{ marginTop: 12 }}>
        {(["dev", "bundler", "sniper", "organic"] as const).map((role) => (
          <span className="item" key={role}>
            <span className="swatch" style={{ background: ROLE_COLOR[role] }} />
            <Term id={`role.${role}`}>{role === "organic" ? "органика / без роли" : role}</Term>
          </span>
        ))}
        <span className="item">
          <span className="swatch" style={{ background: "transparent", border: "2px solid #e6edf3" }} />
          член кластера
        </span>
      </div>
      <div className="legend" style={{ marginTop: 8 }}>
        {(["funding", "cex_deposit", "co_entry", "fingerprint"] as const).map((type) => (
          <span className="item" key={type}>
            <span
              className="line"
              style={{
                borderTopStyle: EDGE_STYLE[type]!.dash.length ? "dashed" : "solid",
                borderTopColor: EDGE_STYLE[type]!.color,
              }}
            />
            <Term id={`edge.${type}`}>{EDGE_STYLE[type]!.title}</Term>
          </span>
        ))}
        <span className="item">толщина — вес связи · клик по узлу подсвечивает его связи</span>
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
