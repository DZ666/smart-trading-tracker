"use client";

import { useEffect, useRef } from "react";
import { createChart, LineStyle, type IChartApi, type UTCTimestamp } from "lightweight-charts";

interface TradePoint { time: number; price: number; side: string; isCluster: boolean; role: string | null }
interface PositionMark { openedAt: number | null; closedAt: number | null; reason: string | null }

/**
 * Свечи с маркерами (раздел 12.2/12.4 ТЗ): вход кластера, вход бота,
 * выходы, миграция. lightweight-charts выбрана в ТЗ, и она же
 * единственная из лёгких, которая тянет десятки тысяч точек без лагов.
 */
export function TokenChart({
  trades, positions, migratedAt,
}: { trades: TradePoint[]; positions: PositionMark[]; migratedAt: number | null }) {
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);

  useEffect(() => {
    if (!ref.current || trades.length === 0) return;
    const chart = createChart(ref.current, {
      height: 420,
      layout: { background: { color: "#161b22" }, textColor: "#e6edf3" },
      grid: { vertLines: { color: "#30363d" }, horzLines: { color: "#30363d" } },
      timeScale: { timeVisible: true, secondsVisible: true },
      rightPriceScale: { borderColor: "#30363d" },
    });
    chartRef.current = chart;

    // Свечи по секундным бакетам: сделки в мемкоинах идут пачками,
    // и линия по каждой сделке превращается в кашу.
    const buckets = new Map<number, { o: number; h: number; l: number; c: number }>();
    for (const t of trades) {
      const b = buckets.get(t.time);
      if (!b) buckets.set(t.time, { o: t.price, h: t.price, l: t.price, c: t.price });
      else {
        b.h = Math.max(b.h, t.price);
        b.l = Math.min(b.l, t.price);
        b.c = t.price;
      }
    }
    const series = chart.addCandlestickSeries({
      upColor: "#3fb950", downColor: "#f85149",
      borderVisible: false, wickUpColor: "#3fb950", wickDownColor: "#f85149",
    });
    series.setData(
      [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([time, v]) => ({
        time: time as UTCTimestamp, open: v.o, high: v.h, low: v.l, close: v.c,
      })),
    );

    const markers = [];
    const firstClusterBuy = trades.find((t) => t.isCluster && t.side === "buy");
    if (firstClusterBuy) {
      markers.push({
        time: firstClusterBuy.time as UTCTimestamp, position: "belowBar" as const,
        color: "#d29922", shape: "arrowUp" as const, text: "вход кластера",
      });
    }
    for (const t of trades.filter((x) => x.isCluster && x.side === "sell").slice(0, 20)) {
      markers.push({
        time: t.time as UTCTimestamp, position: "aboveBar" as const,
        color: "#f85149", shape: "arrowDown" as const, text: "выход кластера",
      });
    }
    for (const p of positions) {
      if (p.openedAt) {
        markers.push({
          time: p.openedAt as UTCTimestamp, position: "belowBar" as const,
          color: "#58a6ff", shape: "circle" as const, text: "вход бота",
        });
      }
      if (p.closedAt) {
        markers.push({
          time: p.closedAt as UTCTimestamp, position: "aboveBar" as const,
          color: "#58a6ff", shape: "circle" as const, text: `выход бота: ${p.reason ?? ""}`,
        });
      }
    }
    series.setMarkers(markers.sort((a, b) => Number(a.time) - Number(b.time)));

    if (migratedAt) {
      series.createPriceLine({
        price: trades.find((t) => t.time >= migratedAt)?.price ?? 0,
        color: "#8b949e", lineStyle: LineStyle.Dashed, lineWidth: 1,
        axisLabelVisible: true, title: "миграция",
      });
    }
    chart.timeScale().fitContent();

    const resize = () => chart.applyOptions({ width: ref.current?.clientWidth ?? 800 });
    resize();
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("resize", resize);
      chart.remove();
    };
  }, [trades, positions, migratedAt]);

  if (trades.length === 0) return <p className="muted">по этому токену нет сделок в индексе</p>;
  return <div ref={ref} />;
}
