import type { ExitTrigger } from "@stt/queue";

export interface PositionView {
  id: number;
  entryPrice: bigint;
  peakPrice: bigint;
  tokenAmount: bigint;
  entrySol: bigint;
  realizedPnlSol: bigint;
  openedAtMs: number;
  /** сколько уровней тейка уже отработало */
  levelsDone: number;
}

export interface MarketView {
  price: bigint;
  /** ликвидность сейчас относительно момента входа, 0..1 */
  liquidityRatio: number;
  nowMs: number;
}

export interface ClusterExitParams {
  /** на каком множителе кластер сам сбрасывает supply */
  medianDevExitMultiple: number;
  /** сколько у нас есть времени на выход */
  medianTimeToPeakSec: number;
}

export interface ExitConfig {
  levels: { atFraction: number; sellFraction: number }[];
  trailingStopPct: number;
  stopLossPct: number;
  liquidityDropPct: number;
  minHoldSec: number;
}

export interface ExitAction {
  trigger: ExitTrigger;
  /** доля ОСТАТКА позиции к продаже */
  fraction: number;
  note: string;
}

/**
 * Раздел 8 ТЗ, правила выхода. Здесь и живёт стратегия: мы входим вместе
 * с командой, но обязаны выйти раньше неё.
 *
 * Порядок проверок = порядок приоритетов из таблицы ТЗ. Возвращаем
 * ПЕРВОЕ сработавшее правило: смешивать «частичный тейк» и «падение
 * ликвидности» в одном тике бессмысленно — при падении ликвидности
 * продаём всё.
 *
 * Функция чистая: никаких обращений к сети и БД. Это позволяет прогонять
 * её на исторических данных в бэктесте ровно тем же кодом, что в live —
 * иначе бэктест проверяет не ту стратегию, которая потом торгует.
 */
export function planExit(
  pos: PositionView,
  market: MarketView,
  cluster: ClusterExitParams,
  cfg: ExitConfig,
): ExitAction | null {
  if (pos.tokenAmount <= 0n || pos.entryPrice <= 0n) return null;

  const heldSec = (market.nowMs - pos.openedAtMs) / 1000;
  const multiple = Number(market.price) / Number(pos.entryPrice);

  // Высший приоритет: пул обвалился — закрываемся немедленно.
  if (market.liquidityRatio <= 1 - cfg.liquidityDropPct / 100) {
    return {
      trigger: "liquidity_drop",
      fraction: 1,
      note: `ликвидность упала до ${(market.liquidityRatio * 100).toFixed(0)}% от входа`,
    };
  }

  // Защита от мгновенного выхода на шуме первых секунд.
  if (heldSec < cfg.minHoldSec) return null;

  // Целевые множители: считаются ОТ множителя выхода кластера и всегда
  // ниже него. Если у кластера нет предсказуемого выхода, скоринг его
  // в активный список не пускает, поэтому здесь devExit всегда > 0.
  const devExit = cluster.medianDevExitMultiple > 1 ? cluster.medianDevExitMultiple : 2;
  const level = cfg.levels[pos.levelsDone];
  if (level) {
    const target = 1 + (devExit - 1) * level.atFraction;
    if (multiple >= target) {
      // Первый уровень — «вернуть вложенное»: продаём столько, чтобы
      // вернуть вход в SOL. Дальше в рынке только прибыль.
      if (pos.levelsDone === 0) {
        const fraction = Math.min(1, 1 / multiple);
        return {
          trigger: "return_principal",
          fraction,
          note: `×${multiple.toFixed(2)} — возвращаем вложенное (${(fraction * 100).toFixed(0)}%)`,
        };
      }
      return {
        trigger: "target_multiple",
        fraction: level.sellFraction,
        note: `×${multiple.toFixed(2)} >= цели ×${target.toFixed(2)} (уровень ${pos.levelsDone + 1})`,
      };
    }
  }

  // Time stop: позиция старше median_time_to_peak_sec кластера.
  // Дальше держать нечего — пик у этой команды статистически уже был.
  if (cluster.medianTimeToPeakSec > 0 && heldSec > cluster.medianTimeToPeakSec) {
    return {
      trigger: "time_stop",
      fraction: 1,
      note: `держим ${Math.round(heldSec)}с > ${Math.round(cluster.medianTimeToPeakSec)}с медианы до пика`,
    };
  }

  // Жёсткий стоп от входа проверяется РАНЬШЕ трейлинга: когда позиция
  // сразу ушла в минус, пик равен входу и трейлинг срабатывал бы вместо
  // стопа, пряча настоящую причину выхода в отчётах.
  if (multiple <= 1 - cfg.stopLossPct / 100) {
    return {
      trigger: "stop_loss",
      fraction: 1,
      note: `-${((1 - multiple) * 100).toFixed(0)}% от входа`,
    };
  }

  // Trailing stop от пика.
  if (pos.peakPrice > 0n) {
    const fromPeak = 1 - Number(market.price) / Number(pos.peakPrice);
    if (fromPeak >= cfg.trailingStopPct / 100) {
      return {
        trigger: "trailing_stop",
        fraction: 1,
        note: `-${(fromPeak * 100).toFixed(0)}% от пика`,
      };
    }
  }

  return null;
}
