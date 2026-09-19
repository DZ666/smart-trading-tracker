/**
 * Тонкая прослойка над @stt/db: сервисам удобнее импортировать один модуль,
 * а тестам — подменять его целиком.
 */
export {
  writeDecodedBatch, getCursor, setCursor, recordGaps, takeGaps, markGapFilled,
  pendingGapCount, markMigrated, computeRolesForToken, tokensAwaitingRoles,
  getPool, closePool,
} from "@stt/db";

export const indexerRowsTotalKeys = ["tokens", "trades", "transfers", "wallets"] as const;
