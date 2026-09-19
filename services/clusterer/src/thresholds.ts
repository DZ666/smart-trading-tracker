/**
 * Пороги кластеризации (раздел 5 ТЗ). Вынесены в одно место, потому что
 * ручная проверка 20 кластеров по Solscan заканчивается именно правкой
 * этих чисел, а не кода.
 */
export interface ClusterThresholds {
  /** ребро funding: фандер, раздавший больше этого числа кошельков, — сервис */
  maxFunderOutDegree: number;
  /** ребро cex_deposit: депозит-адрес биржи персональный, отправителей немного */
  cexDepositMinSenders: number;
  cexDepositMaxSenders: number;
  /** ребро co_entry: окно совместного входа и минимум пересечений */
  coEntrySlotWindow: number;
  coEntryMinSharedTokens: number;
  coEntryMinJaccard: number;
  /** ребро fingerprint: совпадений параметров транзакции */
  fingerprintMinMatches: number;
  /** эвристика исключений: >N контрагентов — сервисный адрес */
  excludeDegreeThreshold: number;
  /** рёбра слабее — игнорируются */
  minEdgeWeight: number;
  /** компонент больше — склейка через сервисный адрес, отбрасываем */
  maxClusterSize: number;
}

export const DEFAULT_THRESHOLDS: ClusterThresholds = {
  maxFunderOutDegree: 100,
  cexDepositMinSenders: 2,
  cexDepositMaxSenders: 20,
  coEntrySlotWindow: 5,
  coEntryMinSharedTokens: 3,
  coEntryMinJaccard: 0.25,
  fingerprintMinMatches: 5,
  excludeDegreeThreshold: 10_000,
  minEdgeWeight: 0.3,
  maxClusterSize: 500,
};
