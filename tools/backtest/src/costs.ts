/**
 * Раздел 10 ТЗ: что симулируем честно.
 *
 * Главная ловушка бэктеста — посчитать вход по цене кластера и без
 * издержек. Тогда получаются красивые цифры, не имеющие отношения
 * к будущему. Здесь собраны все четыре поправки из ТЗ.
 */
export interface CostModel {
  /** наш вход не в цене кластера, а через N секунд */
  entryDelaySec: number;
  /** доля транзакций, которые не проходят */
  failureRate: number;
  /** комиссия сети за подпись */
  baseFeeLamports: bigint;
  /** priority fee по историческим медианам */
  priorityFeeLamports: bigint;
  /** Jito tip по историческим медианам */
  jitoTipLamports: bigint;
}

export const DEFAULT_COSTS: CostModel = {
  entryDelaySec: 2,
  failureRate: 0.15,
  baseFeeLamports: 5_000n,
  priorityFeeLamports: 200_000n,
  jitoTipLamports: 100_000n,
};

/**
 * Проскальзывание по фактической глубине пула, а не фиксированный процент.
 *
 * Глубину аппроксимируем объёмом торгов в окне вокруг сделки: прямого
 * состояния пула в истории у нас нет, а объём в минуту — доступная и
 * честная мера того, сколько рынок переваривает без сдвига цены.
 * Модель постоянного произведения: impact = size / (depth + size).
 */
export function slippageBps(sizeLamports: bigint, depthLamports: bigint): number {
  if (depthLamports <= 0n) return 10_000; // пустой пул: считаем, что съели всё
  const size = Number(sizeLamports);
  const depth = Number(depthLamports);
  return Math.min(10_000, Math.round((size / (depth + size)) * 10_000));
}

export function applySlippage(amount: bigint, bps: number): bigint {
  return (amount * BigInt(10_000 - Math.min(9_999, bps))) / 10_000n;
}

export function totalFees(c: CostModel): bigint {
  return c.baseFeeLamports + c.priorityFeeLamports + c.jitoTipLamports;
}
