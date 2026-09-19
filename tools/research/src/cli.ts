import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDataset } from "./load.js";
import { clusterWallets } from "./cluster.js";
import { scoreClusters } from "./score.js";
import { formatReport, verdict } from "./report.js";
import { toCsv } from "./csv.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const DATA_DIR = process.env["STT_RESEARCH_DATA"] ?? join(ROOT, "research", "data");

const USAGE = `
Этап 0 — локальный анализ выгрузок Dune.

  pnpm research -- cluster   склейка кошельков в кластеры (union-find, раздел 5)
  pnpm research -- score     досье и PnL кластеров (раздел 6)
  pnpm research -- report    полный отчёт + критерий продолжения этапа

Данные берутся из ${DATA_DIR}
Опции: --min-weight=0.3 --max-cluster-size=500 --top=50
`.trim();

function flag(name: string, def: number): number {
  const a = process.argv.find((x) => x.startsWith(`--${name}=`));
  return a ? Number(a.split("=")[1]) : def;
}

async function main(): Promise<void> {
  const cmd = process.argv[2];
  if (!cmd || ["-h", "--help", "help"].includes(cmd)) {
    console.log(USAGE);
    return;
  }

  const ds = await loadDataset(DATA_DIR);
  console.error(
    `загружено: запусков ${ds.launches.length}, ролей ${ds.roles.length}, ` +
      `рёбер ${ds.edges.length}, сделок ${ds.trades.length}, исключений ${ds.exclusions.size}`,
  );

  const cs = clusterWallets(ds, {
    minWeight: flag("min-weight", 0.3),
    maxClusterSize: flag("max-cluster-size", 500),
  });

  if (cmd === "cluster") {
    await mkdir(DATA_DIR, { recursive: true });
    const rows = [...cs.clusters].flatMap(([id, members]) =>
      members.map((w) => ({ cluster_id: id, wallet: w, member_count: members.length })),
    );
    await writeFile(join(DATA_DIR, "cluster_members.csv"), toCsv(rows));
    console.log(`кластеров: ${cs.clusters.size}, кошельков: ${rows.length}`);
    console.log(`отброшено co_entry без сильной связи: ${cs.rejectedCoEntry}, гигантов: ${cs.oversized}`);
    for (const [b, n] of [...cs.sizeHistogram].sort()) console.log(`  ${b.padEnd(8)} ${n}`);
    console.log(`записано ${join(DATA_DIR, "cluster_members.csv")}`);
    return;
  }

  const reports = scoreClusters(ds, cs);

  if (cmd === "score") {
    const rows = reports.map((r) => ({
      rank: r.rank || "",
      cluster_id: r.clusterId,
      member_count: r.memberCount,
      launch_count: r.launchCount,
      early_entry_count: r.earlyEntryCount,
      migration_rate: r.migrationRate.toFixed(4),
      median_peak_multiple: r.medianPeakMultiple.toFixed(4),
      median_time_to_peak_sec: Math.round(r.medianTimeToPeakSec),
      bundle_supply_pct: r.bundleSupplyPct.toFixed(4),
      rug_rate: r.rugRate.toFixed(4),
      realized_pnl_sol: r.realizedPnlSol.toFixed(6),
      median_roi: r.medianRoi.toFixed(4),
      win_rate: r.winRate.toFixed(4),
      trade_count: r.tradeCount,
      profitable_months: r.profitableMonths,
      last_launch_at: r.lastLaunchAt?.toISOString() ?? "",
      is_active: r.rejectReason ? "false" : "true",
      reject_reason: r.rejectReason ?? "",
    }));
    await writeFile(join(DATA_DIR, "cluster_score.csv"), toCsv(rows));
    console.log(`записано ${join(DATA_DIR, "cluster_score.csv")} (${rows.length} строк)`);
    return;
  }

  if (cmd === "report") {
    const text = formatReport(reports, cs, flag("top", 50));
    console.log(text);
    await writeFile(join(DATA_DIR, "stage0_report.txt"), text + "\n");
    process.exitCode = verdict(reports, cs).pass ? 0 : 2;
    return;
  }

  console.error(`неизвестная команда: ${cmd}\n`);
  console.log(USAGE);
  process.exitCode = 1;
}

main().catch((e) => {
  console.error(String(e instanceof Error ? e.message : e));
  process.exit(1);
});
