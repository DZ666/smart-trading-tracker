import { lamportsToSol } from "@stt/core";

export interface SimTrade {
  mint: string;
  clusterId: string;
  openedAt: Date;
  closedAt: Date;
  entrySol: bigint;
  exitSol: bigint;
  pnl: bigint;
  roi: number;
  holdSec: number;
  trigger: string;
}

export interface BacktestMetrics {
  trades: number;
  totalPnlSol: number;
  medianRoi: number;
  meanRoi: number;
  winRate: number;
  maxDrawdown: number;
  /** доля общего PnL, пришедшая из лучшей сделки */
  topTradeShare: number;
  profitFactor: number;
  medianHoldSec: number;
  byTrigger: Record<string, { n: number; pnlSol: number }>;
  equityCurve: number[];
}

const median = (xs: number[]): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? (s[m] as number) : (((s[m - 1] as number) + (s[m] as number)) / 2);
};

export function computeMetrics(trades: readonly SimTrade[]): BacktestMetrics {
  const sorted = [...trades].sort((a, b) => a.closedAt.getTime() - b.closedAt.getTime());
  const equity: number[] = [];
  let cum = 0;
  for (const t of sorted) {
    cum += lamportsToSol(t.pnl);
    equity.push(cum);
  }

  let peak = 0;
  let maxDd = 0;
  for (const v of equity) {
    peak = Math.max(peak, v);
    if (peak > 0) maxDd = Math.min(maxDd, (v - peak) / peak);
  }

  const pnls = sorted.map((t) => lamportsToSol(t.pnl));
  const wins = pnls.filter((p) => p > 0);
  const losses = pnls.filter((p) => p < 0);
  const totalPnl = pnls.reduce((a, b) => a + b, 0);
  const best = Math.max(0, ...pnls);

  const byTrigger: Record<string, { n: number; pnlSol: number }> = {};
  for (const t of sorted) {
    const cell = (byTrigger[t.trigger] ??= { n: 0, pnlSol: 0 });
    cell.n++;
    cell.pnlSol += lamportsToSol(t.pnl);
  }

  return {
    trades: sorted.length,
    totalPnlSol: totalPnl,
    medianRoi: median(sorted.map((t) => t.roi)),
    meanRoi: sorted.length ? sorted.reduce((a, t) => a + t.roi, 0) / sorted.length : 0,
    winRate: sorted.length ? wins.length / sorted.length : 0,
    maxDrawdown: maxDd,
    // Раздел 10: прибыль от одной сделки из ста — не стратегия.
    topTradeShare: totalPnl > 0 ? best / totalPnl : 0,
    profitFactor: losses.length
      ? wins.reduce((a, b) => a + b, 0) / Math.abs(losses.reduce((a, b) => a + b, 0))
      : Number.POSITIVE_INFINITY,
    medianHoldSec: median(sorted.map((t) => t.holdSec)),
    byTrigger,
    equityCurve: equity,
  };
}
