import Link from "next/link";
import {
  clusterFlowSummary, clusterMoneyFlows, clusterWallets, clustersWithFlows,
} from "@/lib/queries";
import { sol } from "@/lib/db";
import { FlowSankey } from "@/components/flow-sankey";
import { FlowExplorer } from "@/components/flow-explorer";
import { Term } from "@/components/term";

export const dynamic = "force-dynamic";

/**
 * Потоки денег вокруг команды (раздел 5 ТЗ — рёбра финансирования).
 *
 * Экран отвечает на три вопроса подряд, и порядок не случаен:
 *   сколько и куда в целом  -> схема сверху;
 *   кто кому конкретно      -> граф;
 *   через какие транзакции  -> панель справа по клику на стрелку.
 *
 * Пополнение свежего кошелька с адреса команды — главный признак
 * подготовки к запуску: новый токен не должен связываться со старыми,
 * поэтому дев заводит чистый кошелёк заранее.
 */
export default async function FlowsPage({
  searchParams,
}: { searchParams: Promise<{ cluster?: string }> }) {
  const params = await searchParams;
  const candidates = await clustersWithFlows();
  const clusterId = params.cluster ?? candidates[0]?.cluster_id ?? null;

  if (!clusterId) {
    return (
      <>
        <h1>Потоки денег</h1>
        <div className="empty">
          <p>Переводов SOL вокруг кластеров пока нет.</p>
          <p className="mono-sm">
            Рёбра финансирования появляются из таблицы переводов, которую наполняет
            индексер, а кластеры — после <code>pnpm jobs:daily</code>. Состояние
            цепочки: <Link href="/data">Данные</Link>.
          </p>
        </div>
      </>
    );
  }

  const [summary, flows, wallets] = await Promise.all([
    clusterFlowSummary(clusterId),
    clusterMoneyFlows(clusterId),
    clusterWallets(clusterId),
  ]);

  const members = wallets.map((w) => w.wallet);
  const byRole = wallets.reduce<Record<string, number>>((acc, w) => {
    const role = w.role ?? "organic";
    acc[role] = (acc[role] ?? 0) + 1;
    return acc;
  }, {});

  return (
    <>
      <h1>Потоки денег</h1>
      <p className="sub">
        Откуда команда берёт деньги, как они расходятся между её кошельками и куда уходят.
        Пополнение свежего кошелька с адреса команды — обычный признак подготовки к запуску.
      </p>

      <div className="row" style={{ marginBottom: 16 }}>
        {candidates.slice(0, 12).map((c) => (
          <Link
            key={c.cluster_id}
            href={`/flows?cluster=${c.cluster_id}`}
            className="badge plain"
            style={c.cluster_id === clusterId
              ? { borderColor: "var(--series-1)", color: "var(--series-1)" }
              : undefined}
          >
            {c.rank ? `#${c.rank} ` : ""}{c.cluster_id.slice(0, 10)} · {c.member_count} кош. · {sol(c.sol, 1)} SOL
          </Link>
        ))}
      </div>

      <div className="grid cols-3" style={{ marginBottom: 16 }}>
        <div className="panel stat">
          <span className="label"><Term id="inflow">пришло извне</Term></span>
          <span className="value">{sol(summary.inflow, 2)} SOL</span>
          <span className="hint">от {summary.sources} адресов</span>
        </div>
        <div className="panel stat">
          <span className="label"><Term id="internal">внутри команды</Term></span>
          <span className="value">{sol(summary.internal, 2)} SOL</span>
          <span className="hint">{summary.members} кошельков</span>
        </div>
        <div className="panel stat">
          <span className="label"><Term id="outflow">ушло наружу</Term></span>
          <span className="value">{sol(summary.outflow, 2)} SOL</span>
          <span className="hint">на {summary.destinations} адресов</span>
        </div>
      </div>

      <div className="panel" style={{ marginBottom: 16 }}>
        <h3>Общая картина</h3>
        <FlowSankey summary={summary} />
      </div>

      <h2>Кто кому и через какие транзакции</h2>
      <p className="sub" style={{ marginBottom: 12 }}>
        <Term id="cluster">Кластер</Term> {clusterId.slice(0, 16)} · {wallets.length} кошельков
        {Object.entries(byRole).map(([role, n]) => (
          <Term key={role} id={`role.${role}`}>
            <span className={`badge ${role}`} style={{ marginLeft: 8 }}>{role} {n}</span>
          </Term>
        ))}
        {" · "}
        <Link href={`/cluster/${clusterId}`}>карточка кластера</Link>
      </p>

      <FlowExplorer nodes={flows.nodes} edges={flows.edges} members={members} />
    </>
  );
}
