import { anchorDiscriminator } from "./anchor.js";

/**
 * Имена инструкций соответствуют IDL программ.
 * Если программа выкатит новую версию с другими именами — правится здесь,
 * и оба сервиса (индексер и трекер) подхватывают изменение вместе,
 * потому что библиотека общая (требование раздела 7 ТЗ).
 */
export const DISC = {
  /**
   * pump.fun переименовал создание токена: раньше `create`, сейчас
   * `create_v2`. Держим обе — историю бэкфилла разбирает старая,
   * живой поток новая. И ни на одну из них нельзя полагаться как на
   * единственный способ: имя поменяется снова.
   */
  PUMP_CREATE: anchorDiscriminator("create"),
  PUMP_CREATE_V2: anchorDiscriminator("create_v2"),
  PUMP_EXTEND_ACCOUNT: anchorDiscriminator("extend_account"),
  PUMP_BUY: anchorDiscriminator("buy"),
  PUMP_SELL: anchorDiscriminator("sell"),
  PUMP_MIGRATE: anchorDiscriminator("migrate"),
  PUMPSWAP_BUY: anchorDiscriminator("buy"),
  PUMPSWAP_SELL: anchorDiscriminator("sell"),
  PUMPSWAP_CREATE_POOL: anchorDiscriminator("create_pool"),
} as const;

/** SPL Token: не Anchor, обычные однобайтовые теги. */
export const SPL_TOKEN_IX = {
  TRANSFER: 3,
  TRANSFER_CHECKED: 12,
} as const;

/** System Program: 4 байта little-endian. */
export const SYSTEM_IX = {
  TRANSFER: 2,
  CREATE_ACCOUNT: 0,
} as const;
