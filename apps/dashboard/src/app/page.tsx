import Link from "next/link";
import { listClusters } from "@/lib/queries";
import { pct, sol } from "@/lib/db";
import { Sparkline } from "@/components/sparkline";
import { Term } from "@/components/term";

export const dynamic = "force-dynamic";

export default async function ClustersPage({
  searchParams,
}: {
  searchParams: Promise<{ all?: string }>;
}) {
  const params = await searchParams;
  const onlyActive = params.all !== "1";
  const clusters = await listClusters(onlyActive);

  return (
    <>
      <h1>Кластеры</h1>
      <p className="sub">
        Досье раздела 6. Скорим кластер, а не кошелёк: кошельки живут 1–2 недели, команда — месяцами.{" "}
        {onlyActive ? (
          <Link href="/?all=1">показать все, включая отсеянные</Link>
        ) : (
          <Link href="/">только активные</Link>
        )}
      </p>

      {clusters.length === 0 ? (
        <div className="empty">
          <p>Скоринг ещё не прогонялся — кластеров нет.</p>
          <p className="mono-sm">
            Кластеры строятся офлайн-частью по накопленной истории: <code>pnpm jobs:daily</code>.
            Ей нужны сделки и трансферы минимум за несколько часов работы индексера —
            рёбра funding берутся из первых пополнений кошельков, а их в пустой базе нет.
          </p>
          <p className="mono-sm">
            Что уже собрано, видно на странице <Link href="/data">Данные</Link>.
          </p>
        </div>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th><Term id="rank">ранг</Term></th>
                <th><Term id="cluster">кластер</Term></th>
                <th className="num">кошельков</th>
                <th className="num"><Term id="launch">запусков</Term></th>
                <th className="num"><Term id="early-entry">входов</Term></th>
                <th className="num"><Term id="migration-rate">миграция</Term></th>
                <th className="num"><Term id="peak-multiple">пик ×</Term></th>
                <th className="num"><Term id="time-to-peak">до пика</Term></th>
                <th className="num"><Term id="dev-exit-multiple">выход ×</Term></th>
                <th className="num"><Term id="bundle-supply">supply</Term></th>
                <th className="num"><Term id="rug-rate">rug</Term></th>
                <th className="num"><Term id="realized-pnl">PnL SOL</Term></th>
                <th className="num"><Term id="win-rate">win</Term></th>
                <th>история</th>
                <th>статус</th>
              </tr>
            </thead>
            <tbody>
              {clusters.map((c) => (
                <tr key={c.cluster_id}>
                  <td className="num">{c.rank ?? "—"}</td>
                  <td>
                    <Link href={`/cluster/${c.cluster_id}`}>{c.cluster_id.slice(0, 12)}</Link>
                  </td>
                  <td className="num">{c.member_count}</td>
                  <td className="num">{c.launch_count}</td>
                  <td className="num">{c.early_entry_count}</td>
                  <td className="num">{pct(c.migration_rate)}</td>
                  <td className="num">{c.median_peak_multiple?.toFixed(1) ?? "—"}</td>
                  <td className="num">{Math.round(c.median_time_to_peak_sec)}с</td>
                  <td className="num">{c.median_dev_exit_multiple?.toFixed(2) ?? "—"}</td>
                  <td className="num">{pct(c.bundle_supply_pct)}</td>
                  <td className="num">{pct(c.rug_rate)}</td>
                  <td className={`num ${Number(c.realized_pnl_sol) >= 0 ? "pos" : "neg"}`}>
                    {sol(c.realized_pnl_sol)}
                  </td>
                  <td className="num">{pct(c.win_rate)}</td>
                  <td>
                    <Sparkline clusterId={c.cluster_id} />
                  </td>
                  <td>
                    {c.is_active ? (
                      <span className="badge ok">активен</span>
                    ) : (
                      <span className="mono-sm">{c.reject_reason ?? "не в top-N"}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
