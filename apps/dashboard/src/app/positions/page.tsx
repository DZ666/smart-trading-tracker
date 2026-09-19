import Link from "next/link";
import { positionsWithPnl } from "@/lib/queries";
import { sol } from "@/lib/db";
import { EquityCurve } from "@/components/equity-curve";

export const dynamic = "force-dynamic";
import { Term } from "@/components/term";

export default async function PositionsPage() {
  const positions = await positionsWithPnl();
  const closed = positions.filter((p) => p.closed_at);

  let cumulative = 0;
  const curve = closed
    .slice()
    .reverse()
    .map((p) => {
      const pnl = (Number(p.realized_pnl_sol) - Number(p.entry_sol)) / 1e9;
      cumulative += pnl;
      return { at: p.closed_at?.slice(5, 16) ?? "", equity: Number(cumulative.toFixed(4)), roi: pnl / (Number(p.entry_sol) / 1e9 || 1) };
    });

  const total = curve.at(-1)?.equity ?? 0;
  const wins = curve.filter((c) => c.roi > 0).length;

  return (
    <>
      <h1>Позиции и PnL</h1>
      <p className="sub">
        Закрытых сделок: {closed.length}, прибыльных: {wins}, суммарный PnL:{" "}
        <b className={total >= 0 ? "pos" : "neg"}>{total.toFixed(4)} SOL</b>
      </p>

      <div className="panel">
        <EquityCurve data={curve} />
      </div>

      <h2>Сделки</h2>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>id</th><th><Term id="mint">mint</Term></th><th><Term id="cluster">кластер</Term></th><th><Term id="mode.live">режим</Term></th><th>состояние</th>
              <th className="num">вход</th><th className="num">получено</th><th className="num"><Term id="realized-pnl">PnL</Term></th>
              <th>открыта</th><th>закрыта</th><th>правило</th>
            </tr>
          </thead>
          <tbody>
            {positions.map((p) => {
              const pnl = Number(p.realized_pnl_sol) - Number(p.entry_sol);
              return (
                <tr key={p.id}>
                  <td>{p.id}</td>
                  <td><Link href={`/token/${p.mint}`}>{p.mint.slice(0, 14)}…</Link></td>
                  <td>{p.cluster_id ? <Link href={`/cluster/${p.cluster_id}`}>{p.cluster_id.slice(0, 10)}</Link> : "—"}</td>
                  <td>{p.mode}</td>
                  <td>{p.state}</td>
                  <td className="num">{sol(p.entry_sol)}</td>
                  <td className="num">{sol(p.realized_pnl_sol)}</td>
                  <td className={`num ${pnl >= 0 ? "pos" : "neg"}`}>{sol(pnl)}</td>
                  <td className="mono-sm">{p.opened_at?.slice(5, 19) ?? "—"}</td>
                  <td className="mono-sm">{p.closed_at?.slice(5, 19) ?? "—"}</td>
                  <td>{p.close_reason ?? "—"}</td>
                </tr>
              );
            })}
            {positions.length === 0 && (
              <tr>
                <td colSpan={11} className="muted">
                  Позиций не было. Они открываются по сигналам трекера, а те — по активным
                  кластерам. Плюс в режиме dry-run сделки не совершаются вовсе:
                  для симуляции с реальными котировками нужен TRADING_MODE=paper.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
