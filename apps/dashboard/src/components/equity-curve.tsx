"use client";

import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";

interface Point { at: string; equity: number; roi: number }

/**
 * Раздел 12.2: кривая капитала плюс гистограмма распределения ROI.
 * Вторая важнее первой: красивая кривая, собранная из одной сделки
 * с ×50 и сотни убыточных, — это не стратегия, и видно это только
 * на распределении.
 */
export function EquityCurve({ data }: { data: Point[] }) {
  if (data.length === 0) return <p className="muted">нет закрытых сделок</p>;

  const buckets = new Map<string, number>();
  for (const d of data) {
    const key =
      d.roi < -0.5 ? "< -50%" : d.roi < -0.2 ? "-50..-20%" : d.roi < 0 ? "-20..0%"
      : d.roi < 0.2 ? "0..20%" : d.roi < 0.5 ? "20..50%" : d.roi < 2 ? "50..200%" : "> 200%";
    buckets.set(key, (buckets.get(key) ?? 0) + 1);
  }
  const order = ["< -50%", "-50..-20%", "-20..0%", "0..20%", "20..50%", "50..200%", "> 200%"];
  const hist = order.filter((k) => buckets.has(k)).map((k) => ({ bucket: k, n: buckets.get(k) ?? 0 }));

  return (
    <div className="grid cols-2">
      <div>
        <h2 style={{ marginTop: 0 }}>Кривая капитала, SOL</h2>
        <ResponsiveContainer width="100%" height={260}>
          <AreaChart data={data}>
            <CartesianGrid stroke="#30363d" strokeDasharray="3 3" />
            <XAxis dataKey="at" stroke="#8b949e" fontSize={11} minTickGap={40} />
            <YAxis stroke="#8b949e" fontSize={11} />
            <Tooltip contentStyle={{ background: "#161b22", border: "1px solid #30363d" }} />
            <Area type="monotone" dataKey="equity" stroke="#58a6ff" fill="#58a6ff33" />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <div>
        <h2 style={{ marginTop: 0 }}>Распределение ROI по сделкам</h2>
        <ResponsiveContainer width="100%" height={260}>
          <BarChart data={hist}>
            <CartesianGrid stroke="#30363d" strokeDasharray="3 3" />
            <XAxis dataKey="bucket" stroke="#8b949e" fontSize={11} />
            <YAxis stroke="#8b949e" fontSize={11} allowDecimals={false} />
            <Tooltip contentStyle={{ background: "#161b22", border: "1px solid #30363d" }} />
            <Bar dataKey="n">
              {hist.map((h) => (
                <Cell key={h.bucket} fill={h.bucket.startsWith("<") || h.bucket.startsWith("-") ? "#f85149" : "#3fb950"} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
