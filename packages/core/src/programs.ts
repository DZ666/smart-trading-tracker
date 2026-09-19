/**
 * Раздел 4 ТЗ: подписка по accountInclude четырёх площадок.
 * Дискриминаторы инструкций стабильны, логи — нет, поэтому парсим по IDL.
 */
export const PROGRAM_IDS = {
  PUMP_FUN: "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P",
  PUMP_SWAP: "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA",
  RAYDIUM_AMM_V4: "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8",
  RAYDIUM_CLMM: "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK",
  METEORA_DLMM: "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo",
  METEORA_DAMM_V2: "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG",
} as const;

export type Venue = "pumpfun" | "pumpswap" | "raydium_amm" | "raydium_clmm" | "meteora_dlmm" | "meteora_damm";

export const PROGRAM_TO_VENUE: Record<string, Venue> = {
  [PROGRAM_IDS.PUMP_FUN]: "pumpfun",
  [PROGRAM_IDS.PUMP_SWAP]: "pumpswap",
  [PROGRAM_IDS.RAYDIUM_AMM_V4]: "raydium_amm",
  [PROGRAM_IDS.RAYDIUM_CLMM]: "raydium_clmm",
  [PROGRAM_IDS.METEORA_DLMM]: "meteora_dlmm",
  [PROGRAM_IDS.METEORA_DAMM_V2]: "meteora_damm",
};

export const TRACKED_PROGRAM_IDS: readonly string[] = Object.values(PROGRAM_IDS);

export const SYSTEM_ADDRESSES = {
  WSOL: "So11111111111111111111111111111111111111112",
  SYSTEM_PROGRAM: "11111111111111111111111111111111",
  TOKEN_PROGRAM: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  TOKEN_2022: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  ATA_PROGRAM: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  JUPITER_V6: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
  PUMP_FUN_FEE: "CebN5WGQ4jvEPvsVU4EoHEpgzq1VV7AbicfhtW4xC9iM",
} as const;

/**
 * Раздел 5 ТЗ: обязательные исключения до кластеризации.
 * Без них граф схлопывается в один компонент.
 * Список дополняется вручную + эвристикой ">10 000 контрагентов".
 */
export const EXCLUDED_ADDRESSES: readonly string[] = [
  SYSTEM_ADDRESSES.WSOL,
  SYSTEM_ADDRESSES.SYSTEM_PROGRAM,
  SYSTEM_ADDRESSES.TOKEN_PROGRAM,
  SYSTEM_ADDRESSES.TOKEN_2022,
  SYSTEM_ADDRESSES.ATA_PROGRAM,
  SYSTEM_ADDRESSES.JUPITER_V6,
  SYSTEM_ADDRESSES.PUMP_FUN_FEE,
  // Jito tip accounts
  "96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5",
  "HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe",
  "Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY",
  "ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49",
  "DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh",
  "ADuUkR4vqLUMWXxW9gh6D6L8pMSawimctcNZ5pGwDcEt",
  "DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL",
  "3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT",
];

export const EXCLUDED_SET = new Set<string>(EXCLUDED_ADDRESSES);
