import { clusterHistory } from "@/lib/queries";

/**
 * Спарклайн по истории запусков (раздел 12.2). Рисуем инлайновым SVG:
 * тащить библиотеку графиков ради двадцати точек в ячейке таблицы —
 * это лишние сотни килобайт на странице со списком в 500 строк.
 */
export async function Sparkline({ clusterId }: { clusterId: string }) {
  const history = await clusterHistory(clusterId);
  if (history.length < 2) return <span className="mono-sm">—</span>;

  const values = history.map((h) => Number(h.pnl) / 1e9);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const w = 80;
  const h = 18;
  const points = values
    .map((v, i) => `${(i / (values.length - 1)) * w},${h - ((v - min) / span) * h}`)
    .join(" ");
  const up = (values.at(-1) ?? 0) >= (values[0] ?? 0);

  return (
    <svg width={w} height={h} role="img" aria-label="история PnL по месяцам">
      <polyline points={points} fill="none" stroke={up ? "#3fb950" : "#f85149"} strokeWidth="1.5" />
    </svg>
  );
}
