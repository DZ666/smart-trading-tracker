/**
 * Раздел 3 ТЗ: суммы только в лампортах (bigint), цена только в SOL.
 * Никаких float в денежных полях.
 */
export const LAMPORTS_PER_SOL = 1_000_000_000n;

export type Lamports = bigint;

export function solToLamports(sol: number): Lamports {
  if (!Number.isFinite(sol)) throw new RangeError(`solToLamports: not finite: ${sol}`);
  // через строку, чтобы не ловить двоичную погрешность на .1 + .2
  const [int = "0", frac = ""] = sol.toFixed(9).split(".");
  const sign = int.startsWith("-") ? -1n : 1n;
  const abs = BigInt(int.replace("-", "")) * LAMPORTS_PER_SOL + BigInt(frac.padEnd(9, "0").slice(0, 9));
  return sign * abs;
}

/** Только для отображения и отчётов. Никогда не для арифметики денег. */
export function lamportsToSol(lamports: Lamports): number {
  return Number(lamports) / Number(LAMPORTS_PER_SOL);
}

export function formatSol(lamports: Lamports, decimals = 4): string {
  return lamportsToSol(lamports).toFixed(decimals);
}

/**
 * Цена в SOL за единицу токена, выраженная в целых числах:
 * price = solLamports * 10^PRICE_SCALE / tokenRawAmount.
 * Храним как bigint, чтобы не терять точность на мемкоинах с 6 decimals.
 */
export const PRICE_SCALE = 18n;

export function priceScaled(solLamports: Lamports, tokenRawAmount: bigint): bigint {
  if (tokenRawAmount === 0n) return 0n;
  return (solLamports * 10n ** PRICE_SCALE) / tokenRawAmount;
}

export function priceToNumber(price: bigint): number {
  return Number(price) / Number(10n ** PRICE_SCALE);
}

/** Множитель цены (например, пик к старту) в basis points, чтобы остаться в целых. */
export function multipleBps(from: bigint, to: bigint): number {
  if (from === 0n) return 0;
  return Number((to * 10_000n) / from);
}

export function bpsToMultiple(bps: number): number {
  return bps / 10_000;
}
