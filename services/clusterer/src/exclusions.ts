import { EXCLUDED_ADDRESSES } from "@stt/core";
import { excludeByDegree, markExcluded } from "@stt/db";
import type { ClusterThresholds } from "./thresholds.js";

/**
 * Раздел 5 ТЗ: обязательные исключения ДО кластеризации.
 * Без них всё схлопнется в один компонент — это первая из трёх точек,
 * где проект чаще всего умирает.
 *
 * Ручной список ведём в коде (он маленький и редко меняется), а всё
 * остальное ловим эвристикой по степени в графе.
 */
export async function applyExclusions(t: ClusterThresholds): Promise<{ manual: number; byDegree: number }> {
  // Списки пересекаются по построению: одни и те же роутеры попадают и
  // в базовый список ядра, и в список сервисов кластеризатора.
  const manual = await markExcluded(
    [...new Set([...EXCLUDED_ADDRESSES, ...KNOWN_SERVICE_ADDRESSES])],
    "service",
  );
  const byDegree = await excludeByDegree(t.excludeDegreeThreshold);
  return { manual, byDegree };
}

/**
 * Депозитные и горячие адреса CEX, роутеры, сервисы дистрибуции.
 * Список пополняется вручную по результатам ручной проверки кластеров:
 * если в кластере оказались явно не связанные кошельки, почти всегда
 * виноват адрес отсюда, которого здесь ещё нет.
 */
export const KNOWN_SERVICE_ADDRESSES: readonly string[] = [
  // Binance
  "5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9",
  "2ojv9BAiHUrvsm9gxDe7fJSzbNZSJcxZvf8dqmWGHG8S",
  "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
  // Bybit
  "AC5RDfQFmDS1deWZos921JfqscXdByf8BKHs5ACWjtW2",
  // OKX
  "5VCwKtCXgCJ6kit5FybXjvriW3xELsFDhYrPSqtJNmcD",
  // Coinbase
  "H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS",
  "2AQdpHJ2JpcEgPiATUXjQxA8QmafFegfQwSLWSprPicm",
  // Jupiter v6 + агрегаторы
  "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
  "JUP4Fb2cqiRUcaTHdrPC8h2gNsA2ETXiPDD33WcGuJB",
  // pump.fun служебные
  "CebN5WGQ4jvEPvsVU4EoHEpgzq1VV7AbicfhtW4xC9iM",
  "39azUYFWPz3VHgKCf3VChUwbpURdCHRxjWVowf5jUJjg",
];
