import { anchorDiscriminator } from "./anchor.js";

/**
 * Имена инструкций соответствуют IDL программ.
 * Если программа выкатит новую версию с другими именами — правится здесь,
 * и оба сервиса (индексер и трекер) подхватывают изменение вместе,
 * потому что библиотека общая (требование раздела 7 ТЗ).
 */
export const DISC = {
  /**
   * pump.fun выпускает вторые версии инструкций и не выводит первые из
   * обращения: в одном блоке встречаются и buy, и buy_v2. Держим обе —
   * историю бэкфилла разбирает старая, живой поток обе сразу.
   *
   * Полагаться на этот список как на единственный способ опознать своп
   * нельзя: появится _v3, и мы снова замолчим. Он нужен для скорости и
   * для того, чтобы отличить торговлю от служебных инструкций, а суммы
   * и направление всё равно берутся из балансов.
   */
  PUMP_CREATE: anchorDiscriminator("create"),
  PUMP_CREATE_V2: anchorDiscriminator("create_v2"),
  PUMP_BUY: anchorDiscriminator("buy"),
  PUMP_BUY_V2: anchorDiscriminator("buy_v2"),
  PUMP_SELL: anchorDiscriminator("sell"),
  PUMP_SELL_V2: anchorDiscriminator("sell_v2"),
  PUMP_MIGRATE: anchorDiscriminator("migrate"),

  // Служебные: к торговле отношения не имеют, свопом считать нельзя.
  PUMP_EXTEND_ACCOUNT: anchorDiscriminator("extend_account"),
  PUMP_COLLECT_CREATOR_FEE: anchorDiscriminator("collect_creator_fee"),
  PUMP_COLLECT_CREATOR_FEE_V2: anchorDiscriminator("collect_creator_fee_v2"),
  PUMP_CLOSE_VOLUME_ACC: anchorDiscriminator("close_user_volume_accumulator"),
  PUMP_INIT_VOLUME_ACC: anchorDiscriminator("init_user_volume_accumulator"),
  PUMP_SYNC_VOLUME_ACC: anchorDiscriminator("sync_user_volume_accumulator"),
  PUMPSWAP_BUY: anchorDiscriminator("buy"),
  PUMPSWAP_SELL: anchorDiscriminator("sell"),
  PUMPSWAP_CREATE_POOL: anchorDiscriminator("create_pool"),
} as const;

/**
 * Anchor пишет события через CPI самому себе, и такая «инструкция»
 * начинается с фиксированного дискриминатора. Это не вызов программы,
 * а запись в лог: 881 штука на 60 блоков у pump.fun.
 */
export const ANCHOR_EVENT_CPI = new Uint8Array([228, 69, 165, 46, 81, 203, 154, 29]);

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
