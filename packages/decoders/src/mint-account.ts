/**
 * Раздел 7 ТЗ, фильтр перед выдачей сигнала: mint и freeze authority
 * должны быть отозваны (для не-pump.fun токенов). Невозмоожность
 * допечатать supply или заморозить наш аккаунт — минимальное условие,
 * без которого выход из позиции может оказаться недоступен физически.
 *
 * Раскладка SPL Mint (82 байта):
 *   0..4   mintAuthorityOption (u32)
 *   4..36  mintAuthority
 *   36..44 supply (u64)
 *   44     decimals
 *   45     isInitialized
 *   46..50 freezeAuthorityOption (u32)
 *   50..82 freezeAuthority
 */
export interface MintAccount {
  mintAuthorityRevoked: boolean;
  freezeAuthorityRevoked: boolean;
  supply: bigint;
  decimals: number;
}

export function parseMintAccount(base64: string): MintAccount | null {
  const buf = Buffer.from(base64, "base64");
  if (buf.length < 82) return null;
  let supply = 0n;
  for (let i = 43; i >= 36; i--) supply = (supply << 8n) | BigInt(buf[i] as number);
  return {
    mintAuthorityRevoked: buf.readUInt32LE(0) === 0,
    freezeAuthorityRevoked: buf.readUInt32LE(46) === 0,
    supply,
    decimals: buf[44] as number,
  };
}
