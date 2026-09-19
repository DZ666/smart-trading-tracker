import Link from "next/link";
import { tokenTimeline } from "@/lib/queries";
import { sol } from "@/lib/db";
import { TokenChart } from "@/components/token-chart";

export const dynamic = "force-dynamic";
import { Term } from "@/components/term";

/**
 * Разбор токена — самый важный экран дашборда (раздел 12.2 ТЗ).
 * Он отвечает на вопрос «почему мы потеряли на этой сделке»: видно,
 * вошли ли мы поздно, вышли ли после кластера, или фильтр пропустил
 * заведомо плохой запуск. Без него отладка стратегии — гадание.
 */
export default async function TokenPage({ params }: { params: Promise<{ mint: string }> }) {
  const { mint } = await params;
  const { token, trades, positions, signals } = await tokenTimeline(mint);

  if (!token) return <div className="empty">Токен {mint} не найден в индексе.</div>;

  const clusterEntries = trades.filter((t) => t.cluster_id && t.side === "buy");
  const clusterExits = trades.filter((t) => t.cluster_id && t.side === "sell");
  const firstClusterExit = clusterExits[0];
  const ourExit = positions.find((p) => p.closed_at)?.closed_at ?? null;
  const lateExit = firstClusterExit && ourExit && new Date(ourExit) > new Date(firstClusterExit.block_time);

  return (
    <>
      <h1>
        {token.symbol ?? "—"} <span className="mono-sm">{token.mint}</span>
      </h1>
      <p className="sub">
        создан {token.created_at.slice(0, 19)} на {token.launchpad}, создатель{" "}
        <a href={`https://solscan.io/account/${token.creator}`} target="_blank" rel="noreferrer">
          {token.creator.slice(0, 12)}…
        </a>
        {token.migrated_at ? `, мигрировал ${token.migrated_at.slice(0, 19)}` : ", не мигрировал"}
      </p>

      {lateExit && (
        <div className="panel" style={{ borderColor: "var(--red)", marginBottom: 16 }}>
          <b className="neg">Мы вышли ПОСЛЕ кластера.</b> Кластер начал продавать{" "}
          {firstClusterExit.block_time.slice(11, 19)}, мы закрылись {ourExit?.slice(11, 19)}. Вся прибыль
          стратегии в том, чтобы выйти раньше — здесь этого не произошло.
        </div>
      )}

      <div className="panel">
        <TokenChart
          trades={trades.map((t) => ({
            time: Math.floor(new Date(t.block_time).getTime() / 1000),
            price: Number(t.price) / 1e18,
            side: t.side,
            isCluster: Boolean(t.cluster_id),
            role: t.role,
          }))}
          positions={positions.map((p) => ({
            openedAt: p.opened_at ? Math.floor(new Date(p.opened_at).getTime() / 1000) : null,
            closedAt: p.closed_at ? Math.floor(new Date(p.closed_at).getTime() / 1000) : null,
            reason: p.close_reason,
          }))}
          migratedAt={token.migrated_at ? Math.floor(new Date(token.migrated_at).getTime() / 1000) : null}
        />
      </div>

      <h2>Сигналы ({signals.length})</h2>
      <table>
        <thead>
          <tr><th>время</th><th><Term id="signal">тип</Term></th><th><Term id="cluster">кластер</Term></th><th className="num">задержка</th><th>решение</th></tr>
        </thead>
        <tbody>
          {signals.map((s, i) => (
            <tr key={i}>
              <td className="mono-sm">{s.detected_at.slice(11, 23)}</td>
              <td>{s.kind}</td>
              <td><Link href={`/cluster/${s.cluster_id}`}>{s.cluster_id.slice(0, 12)}</Link></td>
              <td className="num">{s.latency_ms} мс</td>
              <td>{s.acted ? <span className="badge ok">вошли</span> : <span className="mono-sm">{s.reject_reason}</span>}</td>
            </tr>
          ))}
          {signals.length === 0 && <tr><td colSpan={5} className="muted">сигналов по этому токену не было</td></tr>}
        </tbody>
      </table>

      <h2>Наши позиции</h2>
      <table>
        <thead>
          <tr>
            <th>id</th><th><Term id="mode.live">режим</Term></th><th>состояние</th><th className="num">вход SOL</th>
            <th className="num">получено SOL</th><th>открыта</th><th>закрыта</th><th>правило</th>
          </tr>
        </thead>
        <tbody>
          {positions.map((p) => (
            <tr key={p.id}>
              <td>{p.id}</td>
              <td>{p.mode}</td>
              <td>{p.state}</td>
              <td className="num">{sol(p.entry_sol)}</td>
              <td className="num">{sol(p.realized_pnl_sol)}</td>
              <td className="mono-sm">{p.opened_at?.slice(11, 19) ?? "—"}</td>
              <td className="mono-sm">{p.closed_at?.slice(11, 19) ?? "—"}</td>
              <td>{p.close_reason ?? "—"}</td>
            </tr>
          ))}
          {positions.length === 0 && <tr><td colSpan={8} className="muted">позиций не было</td></tr>}
        </tbody>
      </table>

      <h2>Посекундная реконструкция</h2>
      <p className="sub">
        Входов кластера: {clusterEntries.length}, выходов: {clusterExits.length}. Всего сделок по токену: {trades.length}.
      </p>
      <div className="scroll">
        <table>
          <thead>
            <tr><th>время</th><th>кошелёк</th><th>роль</th><th>сторона</th><th className="num">SOL</th><th><Term id="cluster">кластер</Term></th></tr>
          </thead>
          <tbody>
            {trades.slice(0, 500).map((t, i) => (
              <tr key={i}>
                <td className="mono-sm">{t.block_time.slice(11, 23)}</td>
                <td className="mono-sm">
                  <a href={`https://solscan.io/account/${t.wallet}`} target="_blank" rel="noreferrer">
                    {t.wallet.slice(0, 10)}…
                  </a>
                </td>
                <td>{t.role ? <span className={`badge ${t.role}`}>{t.role}</span> : "—"}</td>
                <td className={t.side === "buy" ? "pos" : "neg"}>{t.side}</td>
                <td className="num">{sol(t.sol_amount)}</td>
                <td className="mono-sm">
                  {t.cluster_id ? <Link href={`/cluster/${t.cluster_id}`}>{t.cluster_id.slice(0, 10)}</Link> : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
