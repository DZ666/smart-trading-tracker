import type { RiskLimits } from "@stt/config";
import { formatSol, type Lamports } from "@stt/core";
import { limitHitsTotal } from "@stt/metrics";

export interface AccountState {
  /** свободный баланс торгового кошелька */
  balance: Lamports;
  /** банк = баланс + текущая экспозиция */
  bank: Lamports;
  exposure: Lamports;
  openPositions: number;
  tradesLastHour: number;
  tradesToday: number;
  pnlToday: Lamports;
}

export interface RiskDecision { allowed: boolean; reason: string | null; size: Lamports }

/**
 * Раздел 9 ТЗ: лимиты проверяются перед КАЖДОЙ покупкой, любой
 * превышенный — отказ. Бот без лимитов теряет депозит за одну ночь
 * при любом баге в парсере или сигнале.
 *
 * Размер позиции не обрезается молча до лимита там, где это меняет смысл
 * сделки: если денег не хватает на минимальный вход, это отказ, а не
 * «зайдём чем есть».
 */
export class RiskGuard {
  constructor(private readonly limits: RiskLimits) {}

  check(requested: Lamports, state: AccountState): RiskDecision {
    const deny = (limit: string, reason: string): RiskDecision => {
      limitHitsTotal.inc({ limit });
      return { allowed: false, reason, size: 0n };
    };

    if (state.pnlToday <= -this.limits.dailyLossLimit) {
      return deny("daily_loss",
        `дневной лимит убытка достигнут: ${formatSol(state.pnlToday)} SOL`);
    }
    if (state.openPositions >= this.limits.maxOpenPositions) {
      return deny("max_open_positions",
        `открыто позиций ${state.openPositions} из ${this.limits.maxOpenPositions}`);
    }
    if (state.tradesLastHour >= this.limits.maxTradesPerHour) {
      return deny("trades_per_hour", `сделок за час ${state.tradesLastHour}`);
    }
    if (state.tradesToday >= this.limits.maxTradesPerDay) {
      return deny("trades_per_day", `сделок за сутки ${state.tradesToday}`);
    }

    // Размер: минимум из запрошенного, абсолютного лимита и доли банка.
    const pctCap = (state.bank * BigInt(Math.round(this.limits.maxPositionPctOfBank * 100))) / 10_000n;
    let size = requested;
    if (size > this.limits.maxPosition) size = this.limits.maxPosition;
    if (pctCap > 0n && size > pctCap) size = pctCap;

    if (state.exposure + size > this.limits.maxTotalExposure) {
      return deny("max_exposure",
        `экспозиция ${formatSol(state.exposure)} + ${formatSol(size)} выше лимита ${formatSol(this.limits.maxTotalExposure)} SOL`);
    }
    if (state.balance - size < this.limits.minSolReserve) {
      return deny("min_reserve",
        `после покупки останется меньше резерва на комиссии (${formatSol(this.limits.minSolReserve)} SOL)`);
    }
    if (size <= 0n) return deny("zero_size", "нулевой размер позиции");

    return { allowed: true, reason: null, size };
  }
}
