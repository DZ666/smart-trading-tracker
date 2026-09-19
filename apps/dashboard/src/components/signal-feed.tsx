"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

interface Signal {
  id: string; detected_at: string; kind: string; cluster_id: string; mint: string;
  acted: boolean; reject_reason: string | null; latency_ms: number;
  wallets_in_window: number; clusters_in_mint: number;
}

/**
 * Лента в реальном времени. В ТЗ значится WebSocket; здесь Server-Sent
 * Events, потому что поток строго односторонний (сервер -> браузер),
 * а SSE не требует держать рядом с Next отдельный ws-сервер и сам
 * переподключается при обрыве. Если однажды понадобится слать команды
 * из браузера, это место меняется на ws без изменения остального кода.
 */
export function SignalFeed({ initial }: { initial: Signal[] }) {
  const [signals, setSignals] = useState<Signal[]>(initial);
  const [live, setLive] = useState(false);

  useEffect(() => {
    const source = new EventSource("/api/signals/stream");
    source.onopen = () => setLive(true);
    source.onerror = () => setLive(false);
    source.onmessage = (event) => {
      const batch = JSON.parse(event.data as string) as Signal[];
      if (batch.length === 0) return;
      setSignals((prev) => {
        const seen = new Set(prev.map((s) => s.id));
        const fresh = batch.filter((s) => !seen.has(s.id));
        return [...fresh, ...prev].slice(0, 500);
      });
    };
    return () => source.close();
  }, []);

  const acted = signals.filter((s) => s.acted).length;

  return (
    <>
      <p className="sub">
        <span className={live ? "pos" : "neg"}>{live ? "● live" : "○ нет потока"}</span>{" "}
        · показано {signals.length}, из них вошли {acted} ({((acted / (signals.length || 1)) * 100).toFixed(0)}%)
      </p>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>время</th><th>тип</th><th>кластер</th><th>mint</th>
              <th className="num">задержка</th><th className="num">кошельков</th>
              <th className="num">кластеров</th><th>решение</th>
            </tr>
          </thead>
          <tbody>
            {signals.map((s) => (
              <tr key={s.id}>
                <td className="mono-sm">{s.detected_at.slice(11, 23)}</td>
                <td>{s.kind}</td>
                <td><Link href={`/cluster/${s.cluster_id}`}>{s.cluster_id.slice(0, 10)}</Link></td>
                <td><Link href={`/token/${s.mint}`}>{s.mint.slice(0, 14)}…</Link></td>
                <td className={`num ${s.latency_ms > 300 ? "neg" : "pos"}`}>{s.latency_ms} мс</td>
                <td className="num">{s.wallets_in_window}</td>
                <td className="num">{s.clusters_in_mint}</td>
                <td>{s.acted ? <span className="badge ok">вошли</span> : <span className="mono-sm">{s.reject_reason}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
