"use client";

import { useCallback, useEffect, useState } from "react";
import { FlowGraph, type GraphEdge, type GraphNode } from "./flow-graph";

interface Tx { signature: string; amount: string; slot: string; block_time: string; mint: string }

const LAMPORTS = 1e9;
const fmt = (v: number): string => (v >= 1 ? v.toFixed(3) : v.toFixed(5));

/**
 * Граф плюс панель транзакций. Разделение сознательное: граф отвечает
 * на «кто кому и сколько», панель — на «через какие именно транзакции».
 * Держать второе на графе нельзя, там это превращается в кашу.
 */
export function FlowExplorer({
  nodes, edges, members,
}: { nodes: GraphNode[]; edges: GraphEdge[]; members: string[] }) {
  const [selected, setSelected] = useState<GraphEdge | null>(null);
  const [txs, setTxs] = useState<Tx[] | null>(null);
  const [loading, setLoading] = useState(false);

  const onSelectEdge = useCallback((edge: GraphEdge | null) => {
    setSelected(edge);
    setTxs(null);
  }, []);

  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    setLoading(true);
    fetch(`/api/flows/tx?src=${encodeURIComponent(selected.src)}&dst=${encodeURIComponent(selected.dst)}`)
      .then((r) => r.json() as Promise<{ transactions?: Tx[] }>)
      .then((body) => { if (!cancelled) setTxs(body.transactions ?? []); })
      .catch(() => { if (!cancelled) setTxs([]); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [selected]);

  return (
    <div className="split">
      <div className="panel">
        <FlowGraph
          nodes={nodes}
          edges={edges}
          members={new Set(members)}
          onSelectEdge={onSelectEdge}
        />
      </div>

      <div className="panel">
        <h3>Транзакции</h3>
        {!selected && (
          <p className="mono-sm">
            Нажмите на стрелку в графе — здесь появятся переводы, из которых она
            сложена, со ссылками на Solscan. Клик по узлу открывает кошелёк.
          </p>
        )}

        {selected && (
          <>
            <div className="stat" style={{ marginBottom: 12 }}>
              <span className="label">откуда</span>
              <a className="mono-sm" href={`https://solscan.io/account/${selected.src}`} target="_blank" rel="noreferrer">
                {selected.src}
              </a>
              <span className="label" style={{ marginTop: 6 }}>куда</span>
              <a className="mono-sm" href={`https://solscan.io/account/${selected.dst}`} target="_blank" rel="noreferrer">
                {selected.dst}
              </a>
              <span className="value" style={{ marginTop: 8 }}>
                {fmt(Number(selected.sol) / LAMPORTS)} SOL
              </span>
              <span className="hint">{selected.transfers} переводов</span>
            </div>

            {loading && <p className="mono-sm">загружаю…</p>}
            {txs && txs.length === 0 && !loading && <p className="mono-sm">переводов не найдено</p>}
            {txs && txs.length > 0 && (
              <div className="scroll" style={{ maxHeight: 420 }}>
                <table>
                  <thead>
                    <tr><th>время</th><th className="num">SOL</th><th></th></tr>
                  </thead>
                  <tbody>
                    {txs.map((t) => (
                      <tr key={t.signature}>
                        <td className="mono-sm">{t.block_time.slice(0, 19)}</td>
                        <td className="num">{fmt(Number(t.amount) / LAMPORTS)}</td>
                        <td>
                          <a href={`https://solscan.io/tx/${t.signature}`} target="_blank" rel="noreferrer">
                            solscan
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
