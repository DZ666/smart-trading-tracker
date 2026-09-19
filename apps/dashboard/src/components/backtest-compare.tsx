"use client";

import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

const COLORS = ["#58a6ff", "#3fb950", "#d29922", "#f85149", "#a371f7", "#39c5cf", "#db61a2"];

/** Раздел 12.2: кривые капитала нескольких прогонов на одной оси. */
export function BacktestCompare({ runs }: { runs: { name: string; curve: number[] }[] }) {
  const maxLen = Math.max(...runs.map((r) => r.curve.length), 0);
  const data = Array.from({ length: maxLen }, (_, i) => {
    const row: Record<string, number> = { trade: i + 1 };
    for (const r of runs) row[r.name] = r.curve[i] ?? r.curve.at(-1) ?? 0;
    return row;
  });

  return (
    <ResponsiveContainer width="100%" height={380}>
      <LineChart data={data}>
        <CartesianGrid stroke="#30363d" strokeDasharray="3 3" />
        <XAxis dataKey="trade" stroke="#8b949e" fontSize={11} />
        <YAxis stroke="#8b949e" fontSize={11} />
        <Tooltip contentStyle={{ background: "#161b22", border: "1px solid #30363d" }} />
        <Legend />
        {runs.map((r, i) => (
          <Line key={r.name} type="monotone" dataKey={r.name} stroke={COLORS[i % COLORS.length]} dot={false} strokeWidth={r.name === "base" ? 2 : 1} />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}
