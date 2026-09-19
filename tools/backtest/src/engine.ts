import { priceScaled, solToLamports } from "@stt/core";
import { activeClustersAsOf, getPool } from "@stt/db";
import { planExit, type ClusterExitParams, type ExitConfig, type PositionView } from "@stt/strategy";
import { applySlippage, slippageBps, totalFees, type CostModel } from "./costs.js";
import type { SimTrade } from "./metrics.js";

export interface BacktestParams {
  /** период A: только отбор кластеров. Скоринг видит эти данные */
  periodAStart: Date;
  periodAEnd: Date;
  /** период B: только оценка стратегии. Скоринг эти данные не видел */
  periodBStart: Date;
  periodBEnd: Date;
  positionSizeSol: number;
  maxOpenPositions: number;
  costs: CostModel;
  exit: ExitConfig;
  seed: number;
}

interface CandidateSignal {
  mint: string;
  clusterId: string;
  clusterRank: number;
  detectedAt: Date;
  kind: "launch" | "entry";
  medianDevExitMultiple: number;
  medianTimeToPeakSec: number;
}

interface PricePoint { at: Date; price: bigint; volume: bigint; clusterSell: boolean }

/** Детерминированный ГПСЧ: один и тот же прогон должен давать один результат. */
function makeRng(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13; state >>>= 0;
    state ^= state >> 17;
    state ^= state << 5; state >>>= 0;
    return state / 0xffffffff;
  };
}

/**
 * Раздел 10 ТЗ.
 *
 * Главная ловушка проекта — выживший отбор: найти кластеры, прибыльные
 * в прошлом, на тех же данных посчитать прибыль стратегии и получить
 * красивые цифры. Защита здесь двойная:
 *  1. Периоды A и B не пересекаются, и сделки берутся только из B.
 *  2. Список кластеров на каждую сделку запрашивается через
 *     activeClustersAsOf(момент сделки) — то есть строго тот, что был бы
 *     известен тогда. cluster_score.computed_at раньше момента сделки.
 *
 * Правила выхода — те же самые planExit, что торгуют в live.
 */
export class Backtester {
  private readonly rng: () => number;

  constructor(private readonly params: BacktestParams) {
    this.rng = makeRng(params.seed);
  }

  async run(): Promise<SimTrade[]> {
    const signals = await this.candidateSignals();
    const trades: SimTrade[] = [];
    const openUntil: Date[] = [];

    for (const signal of signals) {
      // Лимит одновременных позиций влияет на результат сильнее, чем кажется:
      // без него бэктест входит везде и показывает недостижимый PnL.
      const stillOpen = openUntil.filter((d) => d > signal.detectedAt).length;
      if (stillOpen >= this.params.maxOpenPositions) continue;

      const trade = await this.simulateOne(signal);
      if (!trade) continue;
      trades.push(trade);
      openUntil.push(trade.closedAt);
    }
    return trades;
  }

  /**
   * Восстанавливаем сигналы так, как их выдал бы трекер: участник
   * активного (на тот момент) кластера создал токен или рано зашёл в чужой.
   */
  private async candidateSignals(): Promise<CandidateSignal[]> {
    const { rows } = await getPool().query<{
      mint: string; wallet: string; at: Date; kind: string;
    }>(
      `SELECT t.mint, t.creator AS wallet, t.created_at AS at, 'launch' AS kind
         FROM token t
        WHERE t.created_at >= $1 AND t.created_at < $2
       UNION ALL
       SELECT r.mint, r.wallet, tk.created_at AS at, 'entry' AS kind
         FROM token_role r
         JOIN token tk ON tk.mint = r.mint
        WHERE r.role IN ('bundler','sniper')
          AND tk.created_at >= $1 AND tk.created_at < $2
       ORDER BY at`,
      [this.params.periodBStart, this.params.periodBEnd],
    );

    const out: CandidateSignal[] = [];
    const seen = new Set<string>();
    // Кэш активного списка по дням: запрашивать его на каждую строку —
    // это тысячи одинаковых запросов, а меняется он раз в сутки.
    const cache = new Map<string, Map<string, { clusterId: string; rank: number; exit: number; t2p: number }>>();

    for (const row of rows) {
      const dayKey = row.at.toISOString().slice(0, 10);
      let byWallet = cache.get(dayKey);
      if (!byWallet) {
        byWallet = new Map();
        for (const c of await activeClustersAsOf(row.at)) {
          for (const w of c.wallets) {
            byWallet.set(w, {
              clusterId: c.clusterId, rank: c.rank,
              exit: c.medianDevExitMultiple, t2p: c.medianTimeToPeakSec,
            });
          }
        }
        cache.set(dayKey, byWallet);
      }

      const cluster = byWallet.get(row.wallet);
      if (!cluster) continue;
      if (seen.has(row.mint)) continue;
      seen.add(row.mint);

      out.push({
        mint: row.mint,
        clusterId: cluster.clusterId,
        clusterRank: cluster.rank,
        detectedAt: row.at,
        kind: row.kind === "launch" ? "launch" : "entry",
        medianDevExitMultiple: cluster.exit,
        medianTimeToPeakSec: cluster.t2p,
      });
    }
    return out;
  }

  private async priceSeries(mint: string, from: Date, clusterId: string): Promise<PricePoint[]> {
    const { rows } = await getPool().query<{
      at: Date; price: string; volume: string; cluster_sell: boolean;
    }>(
      `SELECT t.block_time AS at, t.price_sol::text AS price, t.sol_amount::text AS volume,
              (t.side = 'sell' AND EXISTS (
                 SELECT 1 FROM cluster_member m
                  WHERE m.wallet = t.wallet AND m.cluster_id = $3)) AS cluster_sell
         FROM trade t
        WHERE t.mint = $1 AND t.block_time >= $2
        ORDER BY t.block_time, t.slot
        LIMIT 20000`,
      [mint, from, clusterId],
    );
    return rows.map((r) => ({
      at: r.at,
      price: BigInt(r.price.split(".")[0] ?? "0"),
      volume: BigInt(r.volume.split(".")[0] ?? "0"),
      clusterSell: r.cluster_sell,
    }));
  }

  private async simulateOne(signal: CandidateSignal): Promise<SimTrade | null> {
    const costs = this.params.costs;
    // Вход не в цене кластера, а по цене через 1–3 секунды: берём
    // реальную сделку из истории на соответствующем моменте.
    const entryAt = new Date(signal.detectedAt.getTime() + costs.entryDelaySec * 1000);
    const series = await this.priceSeries(signal.mint, entryAt, signal.clusterId);
    if (series.length < 2) return null;

    // Часть транзакций не проходит — закладываем реалистичную долю неудач.
    if (this.rng() < costs.failureRate) return null;

    const first = series[0] as PricePoint;
    const sizeLamports = solToLamports(this.params.positionSizeSol);
    const depth = depthAround(series, 0);
    const entrySlip = slippageBps(sizeLamports, depth);
    const tokensBought = applySlippage(
      (sizeLamports * 10n ** 18n) / (first.price > 0n ? first.price : 1n),
      entrySlip,
    );
    if (tokensBought <= 0n) return null;

    const entryPrice = priceScaled(sizeLamports, tokensBought);
    const cluster: ClusterExitParams = {
      medianDevExitMultiple: signal.medianDevExitMultiple,
      medianTimeToPeakSec: signal.medianTimeToPeakSec,
    };

    let remaining = tokensBought;
    let peak = entryPrice;
    let proceeds = 0n;
    let fees = totalFees(costs);
    let levelsDone = 0;
    let trigger = "end_of_data";
    let closedAt = first.at;
    const baseVolume = depth;

    for (let i = 1; i < series.length; i++) {
      const point = series[i] as PricePoint;
      if (point.price > peak) peak = point.price;
      closedAt = point.at;

      const view: PositionView = {
        id: 0,
        entryPrice,
        peakPrice: peak,
        tokenAmount: remaining,
        entrySol: sizeLamports,
        realizedPnlSol: proceeds,
        openedAtMs: first.at.getTime(),
        levelsDone,
      };

      // Продажа кластера — высший приоритет, обгоняет все правила.
      const clusterSold = point.clusterSell;
      const action = clusterSold
        ? { trigger: "cluster_sell", fraction: 1, note: "" }
        : planExit(
            view,
            {
              price: point.price,
              liquidityRatio: liquidityRatio(series, i, baseVolume),
              nowMs: point.at.getTime(),
            },
            cluster,
            this.params.exit,
          );
      if (!action) continue;

      const amount = action.fraction >= 1
        ? remaining
        : (remaining * BigInt(Math.round(action.fraction * 10_000))) / 10_000n;
      if (amount <= 0n) continue;

      const exitSlip = slippageBps((amount * point.price) / 10n ** 18n, depthAround(series, i));
      const gross = (amount * point.price) / 10n ** 18n;
      proceeds += applySlippage(gross, exitSlip);
      fees += totalFees(costs);
      remaining -= amount;
      levelsDone++;
      trigger = action.trigger;
      if (remaining <= 0n) break;
    }

    // Остаток на конец данных продаём по последней цене: держать «вечно»
    // в бэктесте — это скрытый способ не признать убыток.
    if (remaining > 0n) {
      const last = series.at(-1) as PricePoint;
      proceeds += applySlippage((remaining * last.price) / 10n ** 18n, 500);
      fees += totalFees(costs);
      closedAt = last.at;
    }

    const pnl = proceeds - sizeLamports - fees;
    return {
      mint: signal.mint,
      clusterId: signal.clusterId,
      openedAt: first.at,
      closedAt,
      entrySol: sizeLamports,
      exitSol: proceeds,
      pnl,
      roi: Number(pnl) / Number(sizeLamports),
      holdSec: (closedAt.getTime() - first.at.getTime()) / 1000,
      trigger,
    };
  }
}

/** Глубина рынка вокруг точки: объём соседних сделок. */
function depthAround(series: readonly PricePoint[], index: number): bigint {
  let sum = 0n;
  for (let i = Math.max(0, index - 10); i < Math.min(series.length, index + 10); i++) {
    sum += (series[i] as PricePoint).volume;
  }
  return sum;
}

function liquidityRatio(series: readonly PricePoint[], index: number, base: bigint): number {
  if (base <= 0n) return 1;
  const now = depthAround(series, index);
  return Math.min(1, Number(now) / Number(base));
}
