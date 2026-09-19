import type { Lamports } from "./money.js";
import type { Venue } from "./programs.js";

/** Раздел 4 ТЗ: разметка ролей внутри токена. */
export type TokenRole = "dev" | "bundler" | "sniper" | "organic";

export type TradeSide = "buy" | "sell";

/** Раздел 9 ТЗ: ровно три режима, по умолчанию самый безопасный. */
export type TradingMode = "dry-run" | "paper" | "live";

export type EdgeType = "funding" | "cex_deposit" | "co_entry" | "fingerprint";

export type SignalKind = "launch" | "entry";

export type PositionState = "pending" | "open" | "closing" | "closed" | "failed";

export interface TokenRow {
  mint: string;
  createdSlot: number;
  creator: string;
  launchpad: Venue;
  migratedAt: Date | null;
  initialLiquidityLamports: Lamports;
}

export interface WalletRow {
  address: string;
  firstSeenSlot: number;
  fundedBy: string | null;
  fundedAt: Date | null;
  label: string | null;
  isExcluded: boolean;
}

export interface TradeRow {
  signature: string;
  ixIndex: number;
  mint: string;
  wallet: string;
  side: TradeSide;
  solLamports: Lamports;
  tokenAmount: bigint;
  priceSol: bigint; // scaled, см. money.priceScaled
  slot: number;
  blockTime: Date;
  venue: Venue;
  priorityFeeLamports: Lamports;
  jitoTipLamports: Lamports;
}

export interface TransferRow {
  signature: string;
  ixIndex: number;
  src: string;
  dst: string;
  mint: string; // SOL -> 'native'
  amount: bigint;
  slot: number;
}

export interface WalletEdge {
  src: string;
  dst: string;
  type: EdgeType;
  weight: number;
  evidenceCount: number;
}

/** Раздел 6 ТЗ: досье на кластер. Скорим кластер, а не кошелёк. */
export interface ClusterDossier {
  clusterId: string;
  memberCount: number;
  launchCount: number;
  earlyEntryCount: number;
  migrationRate: number;
  medianPeakMultiple: number;
  medianTimeToPeakSec: number;
  medianDevExitMultiple: number;
  devHoldsAfterMigration: number;
  bundleSupplyPct: number;
  rugRate: number;
  lastLaunchAt: Date | null;
  realizedPnlSol: number;
  medianRoi: number;
  winRate: number;
  tradeCount: number;
  medianHoldSec: number;
}

/** Раздел 6 ТЗ: фильтры-исключения перед попаданием в активный список. */
export interface ScoringThresholds {
  minLaunchCount: number;
  minLaunchesLast60d: number;
  maxRugRate: number;
  minMedianTimeToPeakSec: number;
  maxBundleSupplyPct: number;
  minMigrationRate: number;
  topN: number;
}

export const DEFAULT_SCORING_THRESHOLDS: ScoringThresholds = {
  minLaunchCount: 5,
  minLaunchesLast60d: 3,
  maxRugRate: 0.5,
  minMedianTimeToPeakSec: 60,
  maxBundleSupplyPct: 0.35,
  minMigrationRate: 0.05,
  topN: 50,
};

/** Раздел 4 ТЗ: пороги разметки ролей. */
export interface RoleThresholds {
  /** покупка в слоте создания или +1 => bundler */
  bundlerMaxSlotDelta: number;
  /** +2..+N => sniper */
  sniperMaxSlotDelta: number;
}

export const DEFAULT_ROLE_THRESHOLDS: RoleThresholds = {
  bundlerMaxSlotDelta: 1,
  sniperMaxSlotDelta: 20,
};

export function classifyRole(
  slotDelta: number,
  isCreator: boolean,
  t: RoleThresholds = DEFAULT_ROLE_THRESHOLDS,
): TokenRole {
  if (isCreator) return "dev";
  if (slotDelta <= t.bundlerMaxSlotDelta) return "bundler";
  if (slotDelta <= t.sniperMaxSlotDelta) return "sniper";
  return "organic";
}
