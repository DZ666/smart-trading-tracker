import Link from "next/link";
import { clusterGraph, clusterHistory, clusterTokens, clusterWallets, listClusters } from "@/lib/queries";
import { pct, sol } from "@/lib/db";
import { ClusterGraph } from "@/components/cluster-graph";
import { MetricsChart } from "@/components/metrics-chart";

export const dynamic = "force-dynamic";
import { Term } from "@/components/term";

export default async function ClusterPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [all, wallets, tokens, history, graph] = await Promise.all([
    listClusters(false),
    clusterWallets(id),
    clusterTokens(id),
    clusterHistory(id),
    clusterGraph(id),
  ]);
  const cluster = all.find((c) => c.cluster_id === id);

  return (
    <>
      <h1>Кластер {id.slice(0, 16)}</h1>
      <p className="sub">
        {cluster
          ? `ранг ${cluster.rank ?? "—"}, кошельков ${cluster.member_count}, запусков ${cluster.launch_count}, ` +
            `миграция ${pct(cluster.migration_rate)}, выход на ×${cluster.median_dev_exit_multiple?.toFixed(2) ?? "—"}`
          : "нет версии скоринга"}
      </p>

      <div className="grid cols-2">
        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Метрики по месяцам</h2>
          <MetricsChart data={history} />
        </div>
        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Граф связей</h2>
          <p className="mono-sm">
            Кластер плюс соседи на расстоянии 1. Цвет узла — роль, толщина ребра — вес.
            Если видно, что два кластера слиплись через один узел с десятками связей,
            это незаблокированный сервисный адрес, а не команда.
          </p>
          <ClusterGraph nodes={graph.nodes} edges={graph.edges} />
        </div>
      </div>

      <h2>Кошельки ({wallets.length})</h2>
      <div className="scroll">
        <table>
          <thead>
            <tr><th>адрес</th><th>роль</th><th className="num">сделок</th><th><Term id="edge.funding">первое финансирование</Term></th></tr>
          </thead>
          <tbody>
            {wallets.map((w) => (
              <tr key={w.wallet}>
                <td>
                  <a href={`https://solscan.io/account/${w.wallet}`} target="_blank" rel="noreferrer">
                    {w.wallet}
                  </a>
                </td>
                <td>{w.role ? <Term id={`role.${w.role}`}><span className={`badge ${w.role}`}>{w.role}</span></Term> : "—"}</td>
                <td className="num">{w.trades}</td>
                <td className="mono-sm">{w.first_seen?.slice(0, 19) ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Токены ({tokens.length})</h2>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th><Term id="mint">mint</Term></th><th>тикер</th><th>создан</th><th><Term id="migration">мигрировал</Term></th>
              <th className="num"><Term id="peak-multiple">пик ×</Term></th><th className="num"><Term id="realized-pnl">PnL кластера</Term></th>
            </tr>
          </thead>
          <tbody>
            {tokens.map((t) => (
              <tr key={t.mint}>
                <td><Link href={`/token/${t.mint}`}>{t.mint.slice(0, 16)}…</Link></td>
                <td>{t.symbol ?? "—"}</td>
                <td className="mono-sm">{t.created_at?.slice(0, 19)}</td>
                <td className="mono-sm">{t.migrated_at?.slice(0, 19) ?? "—"}</td>
                <td className="num">{t.peak_multiple?.toFixed(1) ?? "—"}</td>
                <td className={`num ${Number(t.pnl) >= 0 ? "pos" : "neg"}`}>{sol(t.pnl)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
