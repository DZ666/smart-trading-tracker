import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { BacktestCompare } from "@/components/backtest-compare";

export const dynamic = "force-dynamic";

interface RunReport {
  name: string;
  trades: number;
  metrics: {
    totalPnlSol: number; medianRoi: number; meanRoi: number; winRate: number;
    maxDrawdown: number; topTradeShare: number; profitFactor: number;
    medianHoldSec: number; equityCurve: number[];
  };
}

const OUT_DIR = process.env.BACKTEST_OUT_DIR ?? join(process.cwd(), "..", "..", "backtest-out");

async function loadReports(): Promise<RunReport[]> {
  try {
    const files = (await readdir(OUT_DIR)).filter((f) => f.endsWith(".json"));
    const all: RunReport[] = [];
    for (const f of files) {
      const parsed = JSON.parse(await readFile(join(OUT_DIR, f), "utf8")) as RunReport[];
      all.push(...parsed);
    }
    return all;
  } catch {
    return [];
  }
}

export default async function BacktestPage() {
  const reports = await loadReports();

  if (reports.length === 0) {
    return (
      <>
        <h1>Бэктест</h1>
        <div className="empty">
          Отчётов нет. Прогоните{" "}
          <code>pnpm --filter @stt/backtest start -- --a=… --b=… --sweep</code> — результат ляжет
          в {OUT_DIR}.
        </div>
      </>
    );
  }

  return (
    <>
      <h1>Бэктест</h1>
      <p className="sub">
        Сравнение прогонов на одной оси. Период B не пересекается с периодом отбора кластеров,
        а список кластеров на каждую сделку берётся такой, каким он был бы известен тогда.
      </p>

      <div className="panel">
        <BacktestCompare runs={reports.map((r) => ({ name: r.name, curve: r.metrics.equityCurve }))} />
      </div>

      <h2>Метрики прогонов</h2>
      <table>
        <thead>
          <tr>
            <th>прогон</th><th className="num">сделок</th><th className="num">PnL SOL</th>
            <th className="num">ROI медиана</th><th className="num">win rate</th>
            <th className="num">просадка</th><th className="num">profit factor</th>
            <th className="num">доля лучшей сделки</th><th className="num">удержание</th>
          </tr>
        </thead>
        <tbody>
          {reports.map((r) => (
            <tr key={r.name}>
              <td>{r.name}</td>
              <td className="num">{r.trades}</td>
              <td className={`num ${r.metrics.totalPnlSol >= 0 ? "pos" : "neg"}`}>
                {r.metrics.totalPnlSol.toFixed(3)}
              </td>
              <td className="num">{(r.metrics.medianRoi * 100).toFixed(1)}%</td>
              <td className="num">{(r.metrics.winRate * 100).toFixed(0)}%</td>
              <td className="num neg">{(r.metrics.maxDrawdown * 100).toFixed(0)}%</td>
              <td className="num">{Number.isFinite(r.metrics.profitFactor) ? r.metrics.profitFactor.toFixed(2) : "∞"}</td>
              <td className={`num ${r.metrics.topTradeShare > 0.5 ? "neg" : ""}`}>
                {(r.metrics.topTradeShare * 100).toFixed(0)}%
              </td>
              <td className="num">{Math.round(r.metrics.medianHoldSec)}с</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
