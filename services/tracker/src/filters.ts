import type { SignalKind } from "@stt/core";

/**
 * Раздел 7 ТЗ: фильтры перед выдачей сигнала.
 * Чистые функции без обращений наружу — их можно и нужно тестировать,
 * потому что именно они решают, на что мы тратим деньги.
 */
export interface LaunchContext {
  kind: "launch";
  /** доля supply, которую кластер забрал в бандле */
  bundleSupplyPct: number;
  /** тикер уже отыгрывался этим кластером раньше */
  tickerReplayed: boolean;
  mintAuthorityRevoked: boolean | null;
  freezeAuthorityRevoked: boolean | null;
  hasRecentPosition: boolean;
}

export interface EntryContext {
  kind: "entry";
  tokenAgeSec: number;
  poolLiquiditySol: number;
  mintAuthorityRevoked: boolean | null;
  freezeAuthorityRevoked: boolean | null;
  hasRecentPosition: boolean;
  tickerReplayed: boolean;
}

export type SignalContext = LaunchContext | EntryContext;

export interface FilterThresholds {
  /** забрали больше — не входим: выход из такой позиции невозможен */
  maxBundleSupplyPct: number;
  /** окно возраста токена для сигнала entry */
  minTokenAgeSec: number;
  maxTokenAgeSec: number;
  /** минимальная ликвидность пула в SOL */
  minPoolLiquiditySol: number;
}

export const DEFAULT_FILTERS: FilterThresholds = {
  maxBundleSupplyPct: 0.35,
  minTokenAgeSec: 0,
  maxTokenAgeSec: 900,
  minPoolLiquiditySol: 5,
};

export function filterSignal(
  ctx: SignalContext,
  t: FilterThresholds = DEFAULT_FILTERS,
): string | null {
  if (ctx.hasRecentPosition) return "по этому минту уже была позиция";
  if (ctx.tickerReplayed) return "повторный запуск того же тикера — тест или приманка";

  // Для не-pump.fun токенов authority должны быть отозваны.
  // null означает «не проверяли» (pump.fun гарантирует это по конструкции).
  if (ctx.mintAuthorityRevoked === false) return "mint authority не отозван";
  if (ctx.freezeAuthorityRevoked === false) return "freeze authority не отозван";

  if (ctx.kind === "launch") {
    if (ctx.bundleSupplyPct > t.maxBundleSupplyPct) {
      return `кластер забрал ${(ctx.bundleSupplyPct * 100).toFixed(0)}% supply — выйти будет не у кого`;
    }
    return null;
  }

  if (ctx.tokenAgeSec > t.maxTokenAgeSec) return `токен старше ${t.maxTokenAgeSec}с`;
  if (ctx.tokenAgeSec < t.minTokenAgeSec) return "токен слишком свежий для entry";
  if (ctx.poolLiquiditySol < t.minPoolLiquiditySol) {
    return `ликвидность ${ctx.poolLiquiditySol.toFixed(2)} SOL ниже минимума`;
  }
  return null;
}

/**
 * Раздел 7 ТЗ: приоритет задачи по рангу кластера, launch важнее entry.
 * launch — самый ценный сигнал: мы знаем о токене в том же слоте, в котором
 * он появился, и входим вместе с бандлерами, а не после них.
 */
export function jobPriority(kind: SignalKind, clusterRank: number): number {
  const base = kind === "launch" ? 0 : 1000;
  return base + Math.max(1, Math.min(clusterRank, 999));
}
