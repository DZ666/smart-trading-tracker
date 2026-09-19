"use client";

import { useEffect, useRef } from "react";
import cytoscape from "cytoscape";

interface Node { wallet: string; role: string | null; in_cluster: boolean }
interface Edge { src: string; dst: string; type: string; weight: number }

const ROLE_COLOR: Record<string, string> = {
  dev: "#f85149",
  bundler: "#d29922",
  sniper: "#58a6ff",
  organic: "#8b949e",
};

const EDGE_COLOR: Record<string, string> = {
  funding: "#3fb950",
  cex_deposit: "#58a6ff",
  co_entry: "#d29922",
  fingerprint: "#6e7681",
};

/**
 * Раздел 12.2 ТЗ: граф — не украшение, а инструмент проверки
 * кластеризации. Ограничение по размеру жёсткое: рисуем только
 * один кластер и соседей на расстоянии 1, иначе браузер умрёт.
 */
export function ClusterGraph({ nodes, edges }: { nodes: Node[]; edges: Edge[] }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!ref.current) return;
    const cy = cytoscape({
      container: ref.current,
      elements: [
        ...nodes.map((n) => ({
          data: { id: n.wallet, role: n.role ?? "organic", inCluster: n.in_cluster },
        })),
        ...edges
          .filter((e) => nodes.some((n) => n.wallet === e.src) && nodes.some((n) => n.wallet === e.dst))
          .map((e) => ({
            data: { id: `${e.src}-${e.dst}-${e.type}`, source: e.src, target: e.dst, type: e.type, weight: e.weight },
          })),
      ],
      style: [
        {
          selector: "node",
          style: {
            "background-color": (el: cytoscape.NodeSingular) => ROLE_COLOR[el.data("role") as string] ?? "#8b949e",
            "border-width": (el: cytoscape.NodeSingular) => (el.data("inCluster") ? 2 : 0),
            "border-color": "#e6edf3",
            width: 14,
            height: 14,
            label: "",
          },
        },
        {
          selector: "edge",
          style: {
            "line-color": (el: cytoscape.EdgeSingular) => EDGE_COLOR[el.data("type") as string] ?? "#6e7681",
            width: (el: cytoscape.EdgeSingular) => 1 + Number(el.data("weight")) * 3,
            "curve-style": "haystack",
            opacity: 0.7,
          },
        },
      ],
      layout: { name: "cose", animate: false, nodeRepulsion: () => 12000 },
      wheelSensitivity: 0.2,
    });

    cy.on("tap", "node", (evt) => {
      window.open(`https://solscan.io/account/${evt.target.id()}`, "_blank");
    });
    return () => cy.destroy();
  }, [nodes, edges]);

  if (nodes.length === 0) return <p className="muted">нет рёбер для этого кластера</p>;
  return <div ref={ref} style={{ height: 420, border: "1px solid var(--border)", borderRadius: 4 }} />;
}
