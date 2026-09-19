import { writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { config } from "@stt/config";
import { closePool, getPool } from "@stt/db";
import { Backtester, type BacktestParams } from "./engine.js";
import { computeMetrics, type BacktestMetrics, type SimTrade } from "./metrics.js";
import { DEFAULT_COSTS } from "./costs.js";

const USAGE = `
Бэктест (раздел 10 ТЗ). Периоды A и B ОБЯЗАНЫ не пересекаться.

  pnpm backtest -- --a=2026-03-01:2026-07-01 --b=2026-07-01:2026-09-01 [опции]

Опции:
  --size=0.05            размер позиции в SOL
  --max-open=3           максимум одновременных позиций
  --delay=2              задержка входа в секундах
  --failure-rate=0.15    доля непрошедших транзакций
  --sweep                прогон по сетке параметров TP/SL (чувствительность)
  --out=./backtest-out   куда писать отчёт
`.trim();

function period(flag: string): [Date, Date] {
  const raw = process.argv.find((a) => a.startsWith(`--${flag}=`))?.split("=")[1];
  if (!raw?.includes(":")) throw new Error(`укажите --${flag}=YYYY-MM-DD:YYYY-MM-DD`);
  const [from, to] = raw.split(":");
  return [new Date(`${from}T00:00:00Z`), new Date(`${to}T00:00:00Z`)];
}

function num(flag: string, def: number): number {
  const raw = process.argv.find((a) => a.startsWith(`--${flag}=`))?.split("=")[1];
  return raw === undefined ? def : Number(raw);
}

function report(name: string, m: BacktestMetrics): string {
  const lines = [
    `=== ${name} ===`,
    `сделок:              ${m.trades}`,
    `PnL:                 ${m.totalPnlSol.toFixed(4)} SOL`,
    `ROI медиана/среднее: ${(m.medianRoi * 100).toFixed(1)}% / ${(m.meanRoi * 100).toFixed(1)}%`,
    `win rate:            ${(m.winRate * 100).toFixed(1)}%`,
    `макс. просадка:      ${(m.maxDrawdown * 100).toFixed(1)}%`,
    `profit factor:       ${m.profitFactor === Infinity ? "∞" : m.profitFactor.toFixed(2)}`,
    `доля лучшей сделки:  ${(m.topTradeShare * 100).toFixed(1)}% от общего PnL`,
    `медиана удержания:   ${Math.round(m.medianHoldSec)}с`,
    "по правилам выхода:",
  ];
  for (const [trigger, cell] of Object.entries(m.byTrigger).sort((a, b) => b[1].pnlSol - a[1].pnlSol)) {
    lines.push(`  ${trigger.padEnd(18)} ${String(cell.n).padStart(5)} сделок  ${cell.pnlSol.toFixed(3)} SOL`);
  }
  return lines.join("\n");
}

/**
 * Критерии выхода в live (раздел 10). Бэктест — только первый из них;
 * остальные проверяются 30 днями paper-трейдинга и не сокращаются.
 */
function verdict(m: BacktestMetrics): { pass: boolean; lines: string[] } {
  const checks: [boolean, string][] = [
    [m.totalPnlSol > 0, `положительный PnL на периоде B с издержками: ${m.totalPnlSol.toFixed(3)} SOL`],
    [m.trades >= 50, `сделок для статистики: ${m.trades} (нужно >= 50)`],
    [m.topTradeShare < 0.5, `лучшая сделка даёт ${(m.topTradeShare * 100).toFixed(0)}% PnL (нужно < 50%)`],
    [m.maxDrawdown > -0.5, `максимальная просадка ${(m.maxDrawdown * 100).toFixed(0)}%`],
  ];
  return {
    pass: checks.every(([ok]) => ok),
    lines: checks.map(([ok, text]) => `${ok ? "OK  " : "FAIL"}  ${text}`),
  };
}

async function main(): Promise<void> {
  if (process.argv.includes("--help") || process.argv.length < 3) {
    console.log(USAGE);
    return;
  }
  const [aStart, aEnd] = period("a");
  const [bStart, bEnd] = period("b");
  if (bStart < aEnd) {
    throw new Error(
      "периоды A и B пересекаются. Это и есть заглядывание вперёд: " +
        "кластеры, отобранные на тех же данных, на которых считается прибыль, " +
        "дают цифры, не имеющие отношения к будущему.",
    );
  }

  // Проверяем, что скоринг действительно есть и посчитан до начала периода B.
  const { rows } = await getPool().query<{ n: string; last: Date | null }>(
    "SELECT COUNT(*)::text AS n, MAX(computed_at) AS last FROM cluster_score WHERE computed_at < $1",
    [bStart],
  );
  if (Number(rows[0]?.n ?? 0) === 0) {
    throw new Error(
      `нет ни одной версии cluster_score раньше ${bStart.toISOString()}. ` +
        `Сначала прогоните скоринг на периоде A.`,
    );
  }
  console.log(`скоринг на момент начала периода B: ${rows[0]?.last?.toISOString()}`);

  const base: BacktestParams = {
    periodAStart: aStart, periodAEnd: aEnd,
    periodBStart: bStart, periodBEnd: bEnd,
    positionSizeSol: num("size", 0.05),
    maxOpenPositions: num("max-open", 3),
    costs: {
      ...DEFAULT_COSTS,
      entryDelaySec: num("delay", DEFAULT_COSTS.entryDelaySec),
      failureRate: num("failure-rate", DEFAULT_COSTS.failureRate),
    },
    exit: config().exit,
    seed: num("seed", 42),
  };

  const outDir = process.argv.find((a) => a.startsWith("--out="))?.split("=")[1] ?? "./backtest-out";
  await mkdir(outDir, { recursive: true });

  const runs: { name: string; trades: SimTrade[]; metrics: BacktestMetrics; params: BacktestParams }[] = [];

  const baseTrades = await new Backtester(base).run();
  const baseMetrics = computeMetrics(baseTrades);
  runs.push({ name: "base", trades: baseTrades, metrics: baseMetrics, params: base });
  console.log(report("Базовый прогон, период B", baseMetrics));

  // Чувствительность к параметрам TP/SL: если результат держится только
  // на одной комбинации, это подгонка, а не стратегия.
  if (process.argv.includes("--sweep")) {
    console.log("\nчувствительность к TP/SL:");
    for (const trailing of [25, 35, 50]) {
      for (const stop of [35, 50, 65]) {
        const params: BacktestParams = {
          ...base,
          exit: { ...base.exit, trailingStopPct: trailing, stopLossPct: stop },
        };
        const trades = await new Backtester(params).run();
        const m = computeMetrics(trades);
        runs.push({ name: `trail${trailing}_stop${stop}`, trades, metrics: m, params });
        console.log(
          `  trailing ${String(trailing).padStart(2)}% / stop ${String(stop).padStart(2)}%: ` +
            `PnL ${m.totalPnlSol.toFixed(3)} SOL, сделок ${m.trades}, win ${(m.winRate * 100).toFixed(0)}%`,
        );
      }
    }
  }

  const v = verdict(baseMetrics);
  console.log("\n=== Критерий перехода к paper-трейдингу ===");
  console.log(v.lines.join("\n"));
  console.log(v.pass
    ? "\nВЕРДИКТ: можно запускать paper на 30 дней (раздел 10)."
    : "\nВЕРДИКТ: в live и в paper пока нельзя.");

  await writeFile(
    join(outDir, "report.json"),
    JSON.stringify(
      runs.map((r) => ({ name: r.name, metrics: r.metrics, trades: r.trades.length })),
      (_k, v2: unknown) => (typeof v2 === "bigint" ? v2.toString() : v2),
      2,
    ),
  );
  await writeFile(
    join(outDir, "trades.csv"),
    ["mint,cluster_id,opened_at,closed_at,entry_sol,exit_sol,pnl,roi,hold_sec,trigger",
      ...baseTrades.map((t) =>
        [t.mint, t.clusterId, t.openedAt.toISOString(), t.closedAt.toISOString(),
         t.entrySol, t.exitSol, t.pnl, t.roi.toFixed(4), Math.round(t.holdSec), t.trigger].join(","))].join("\n"),
  );
  console.log(`\nотчёт: ${outDir}/report.json, сделки: ${outDir}/trades.csv`);

  await closePool();
  process.exitCode = v.pass ? 0 : 2;
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
