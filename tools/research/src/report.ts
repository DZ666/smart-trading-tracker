import { median } from "./stats.js";
import type { ClusterSet } from "./cluster.js";
import type { ClusterReport } from "./score.js";

export interface Verdict { pass: boolean; lines: string[] }

/**
 * Критерий продолжения этапа 0 (раздел 13 ТЗ):
 * есть кластеры с устойчивым PnL на 3+ месяцах. Нет — стратегия не работает, стоп.
 */
export function verdict(reports: ClusterReport[], cs: ClusterSet): Verdict {
  const active = reports.filter((r) => !r.rejectReason);
  const stable = active.filter((r) => r.profitableMonths >= 3 && r.realizedPnlSol > 0);

  const lines: string[] = [];
  const giant = [...cs.clusters.values()].filter((m) => m.length > 50).length;

  const checks: [boolean, string][] = [
    [stable.length >= 5, `кластеров с положительным PnL на 3+ месяцах: ${stable.length} (нужно >= 5)`],
    [cs.oversized === 0 && giant < cs.clusters.size * 0.02,
      `гигантских кластеров: отброшено ${cs.oversized}, больше 50 кошельков — ${giant} из ${cs.clusters.size}`],
    [median(active.map((r) => r.medianTimeToPeakSec)) >= 60,
      `медиана time_to_peak по активным: ${Math.round(median(active.map((r) => r.medianTimeToPeakSec)))}с (нужно >= 60)`],
  ];
  for (const [ok, text] of checks) lines.push(`${ok ? "OK  " : "FAIL"}  ${text}`);
  return { pass: checks.every(([ok]) => ok), lines };
}

export function formatReport(reports: ClusterReport[], cs: ClusterSet, topN = 50): string {
  const out: string[] = [];
  const active = reports.filter((r) => !r.rejectReason);

  out.push("=== Кластеризация (раздел 5) ===");
  out.push(`кластеров: ${cs.clusters.size}`);
  out.push(`отброшено co_entry-рёбер без сильной связи: ${cs.rejectedCoEntry}`);
  out.push(`отброшено гигантских компонентов: ${cs.oversized}`);
  out.push("распределение размеров:");
  for (const [b, n] of [...cs.sizeHistogram].sort()) out.push(`  ${b.padEnd(8)} ${n}`);
  out.push("");

  out.push("=== Отбор (раздел 6) ===");
  out.push(`прошли фильтры: ${active.length} из ${reports.length}`);
  const reasons = new Map<string, number>();
  for (const r of reports) {
    if (!r.rejectReason) continue;
    const key = r.rejectReason.replace(/\d+[.,]?\d*/g, "N");
    reasons.set(key, (reasons.get(key) ?? 0) + 1);
  }
  for (const [reason, n] of [...reasons].sort((a, b) => b[1] - a[1])) out.push(`  ${String(n).padStart(5)}  ${reason}`);
  out.push("");

  out.push(`=== Top ${topN} кластеров ===`);
  out.push(
    ["rank", "cluster", "wlt", "lnch", "entry", "migr%", "peak×", "t2peak", "rug%", "PnL SOL", "ROI med", "win%", "мес+"]
      .map((h, i) => h.padEnd([5, 18, 4, 5, 6, 6, 7, 7, 6, 9, 8, 6, 5][i] as number))
      .join(" "),
  );
  for (const r of active.slice(0, topN)) {
    out.push(
      [
        String(r.rank).padEnd(5),
        r.clusterId.padEnd(18),
        String(r.memberCount).padEnd(4),
        String(r.launchCount).padEnd(5),
        String(r.earlyEntryCount).padEnd(6),
        (r.migrationRate * 100).toFixed(0).padEnd(6),
        r.medianPeakMultiple.toFixed(1).padEnd(7),
        `${Math.round(r.medianTimeToPeakSec)}с`.padEnd(7),
        (r.rugRate * 100).toFixed(0).padEnd(6),
        r.realizedPnlSol.toFixed(2).padEnd(9),
        r.medianRoi.toFixed(2).padEnd(8),
        (r.winRate * 100).toFixed(0).padEnd(6),
        String(r.profitableMonths).padEnd(5),
      ].join(" "),
    );
  }
  out.push("");

  const v = verdict(reports, cs);
  out.push("=== Критерий продолжения этапа 0 ===");
  out.push(...v.lines);
  out.push("");
  out.push(v.pass
    ? "ВЕРДИКТ: можно переходить к этапу 1 (индексер). Перед этим — ручная проверка 20 кластеров по Solscan."
    : "ВЕРДИКТ: критерий не выполнен. Либо пороги кластеризации, либо стратегия. Индексер пока не писать.");
  return out.join("\n");
}
