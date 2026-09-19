"use client";

import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

interface Point { month: string; migration_rate: number; median_peak_multiple: number }

/** Раздел 12.2: история метрик кластера во времени. */
export function MetricsChart({ data }: { data: Point[] }) {
  if (data.length < 2) return <p className="muted">нужно минимум две версии скоринга</p>;
  const points = data.map((d) => ({
    month: d.month,
    "migration_rate, %": Number((d.migration_rate * 100).toFixed(1)),
    "median_peak_multiple": Number(d.median_peak_multiple?.toFixed(2) ?? 0),
  }));
  return (
    <ResponsiveContainer width="100%" height={280}>
      <LineChart data={points}>
        <CartesianGrid stroke="#30363d" strokeDasharray="3 3" />
        <XAxis dataKey="month" stroke="#8b949e" fontSize={11} />
        <YAxis yAxisId="left" stroke="#8b949e" fontSize={11} />
        <YAxis yAxisId="right" orientation="right" stroke="#8b949e" fontSize={11} />
        <Tooltip contentStyle={{ background: "#161b22", border: "1px solid #30363d" }} />
        <Legend />
        <Line yAxisId="left" type="monotone" dataKey="migration_rate, %" stroke="#3fb950" dot={false} />
        <Line yAxisId="right" type="monotone" dataKey="median_peak_multiple" stroke="#58a6ff" dot={false} />
      </LineChart>
    </ResponsiveContainer>
  );
}
