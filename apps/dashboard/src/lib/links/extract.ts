import type { ParsedIx, ParsedTx } from "./rpc";

/**
 * Вытаскивает переводы SOL из разобранной транзакции.
 *
 * Берём только System Program: transfer и transferWithSeed, плюс
 * createAccount / createAccountWithSeed — последние это тоже движение
 * лампортов и ровно тот способ, которым часто финансируют свежий
 * кошелёк вместо прямого перевода.
 *
 * ix_index сквозной по транзакции (сначала верхнеуровневые инструкции,
 * затем внутренние) — он нужен только как часть первичного ключа
 * (signature, ix_index) и должен быть устойчивым между запусками, что
 * при фиксированном порядке разбора выполняется.
 */

export interface ExtractedTransfer {
  signature: string;
  ixIndex: number;
  src: string;
  dst: string;
  mint: "native";
  amount: bigint;
  slot: number;
  blockTime: Date;
}

const SYSTEM_TRANSFER_TYPES = new Set([
  "transfer",
  "transferWithSeed",
  "createAccount",
  "createAccountWithSeed",
]);

function lamportsOf(info: Record<string, unknown>): bigint {
  const raw = info["lamports"];
  if (typeof raw === "number") return BigInt(Math.round(raw));
  if (typeof raw === "string") {
    try {
      return BigInt(raw);
    } catch {
      return 0n;
    }
  }
  return 0n;
}

function fromIx(ix: ParsedIx): { src: string; dst: string; amount: bigint } | null {
  if (ix.program !== "system") return null;
  const type = ix.parsed?.type;
  if (type === undefined || !SYSTEM_TRANSFER_TYPES.has(type)) return null;

  const info = ix.parsed?.info;
  if (!info) return null;

  const src = info["source"] ?? info["fromPubkey"];
  const dst = info["destination"] ?? info["newAccount"] ?? info["toPubkey"];
  if (typeof src !== "string" || typeof dst !== "string" || src === dst) return null;

  const amount = lamportsOf(info);
  if (amount <= 0n) return null;

  return { src, dst, amount };
}

export function extractTransfers(signature: string, tx: ParsedTx): ExtractedTransfer[] {
  if (!tx.meta || tx.meta.err) return [];

  const blockTime = new Date((tx.blockTime ?? 0) * 1000);
  const out: ExtractedTransfer[] = [];
  let ixIndex = 0;

  for (const ix of tx.transaction.message.instructions) {
    const hit = fromIx(ix);
    if (hit) {
      out.push({ signature, ixIndex, ...hit, mint: "native", slot: tx.slot, blockTime });
    }
    ixIndex++;
  }

  for (const inner of tx.meta.innerInstructions ?? []) {
    for (const ix of inner.instructions) {
      const hit = fromIx(ix);
      if (hit) {
        out.push({ signature, ixIndex, ...hit, mint: "native", slot: tx.slot, blockTime });
      }
      ixIndex++;
    }
  }

  return out;
}

/**
 * Программы, задействованные в транзакции. Нужны, чтобы отличить
 * финансирование от свопа: перевод внутри свопа контрагентом не делает.
 */
export function programsOf(tx: ParsedTx): Set<string> {
  const set = new Set<string>();
  const add = (ix: ParsedIx): void => {
    if (ix.programId !== undefined) set.add(ix.programId);
  };
  tx.transaction.message.instructions.forEach(add);
  for (const inner of tx.meta?.innerInstructions ?? []) inner.instructions.forEach(add);
  return set;
}

export interface CreatedMint {
  mint: string;
  creator: string;
  launchpad: string;
  slot: number;
  blockTime: Date;
}

/**
 * Создание токена внутри транзакции.
 *
 * Ловим по стандартной инструкции Token Program initializeMint — она
 * есть в любом запуске независимо от площадки и, в отличие от
 * дискриминаторов pump.fun, приходит уже разобранной при
 * encoding: "jsonParsed". Привязываться к формату конкретного
 * лаунчпада значило бы ломаться на каждом новом.
 *
 * Создателем считается mintAuthority из самой инструкции, а не
 * плательщик комиссии: минт часто создают через роутер или релеер, и
 * тогда первый подписант — это инфраструктура, а не команда.
 *
 * Минты внутри транзакций с AMM-программами пропускаем: там создаётся
 * LP-токен пула, а не запуск. Иначе создатель пула выглядит как команда
 * с десятками «запусков», и цифра растёт с каждым обходом.
 */
const MINT_TYPES = new Set(["initializeMint", "initializeMint2"]);

/** Программы пулов: минт внутри такой транзакции — это LP, не запуск. */
const POOL_PROGRAMS = new Set([
  "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA",
  "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8",
  "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK",
  "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo",
  "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG",
]);

function hasPoolProgram(programs: Set<string>): boolean {
  for (const id of POOL_PROGRAMS) if (programs.has(id)) return true;
  return false;
}

export function extractCreatedMints(tx: ParsedTx, programs: Set<string>): CreatedMint[] {
  if (!tx.meta || tx.meta.err) return [];
  if (hasPoolProgram(programs)) return [];

  const payer = tx.transaction.message.accountKeys.find((k) => k.signer)?.pubkey;
  if (payer === undefined) return [];

  const signers = new Set(
    tx.transaction.message.accountKeys.filter((k) => k.signer).map((k) => k.pubkey),
  );

  const launchpad = launchpadOf(programs);
  const blockTime = new Date((tx.blockTime ?? 0) * 1000);
  const out: CreatedMint[] = [];

  const scan = (ix: ParsedIx): void => {
    if (ix.program !== "spl-token" && ix.program !== "spl-token-2022") return;
    const type = ix.parsed?.type;
    if (type === undefined || !MINT_TYPES.has(type)) return;
    const info = ix.parsed?.info;
    const mint = info?.["mint"];
    if (typeof mint !== "string") return;
    const authority = info?.["mintAuthority"];
    // mintAuthority бывает PDA лаунчпада — тогда он одинаков у всех
    // токенов площадки и как «создатель» бесполезен. Берём его только
    // если он же и подписал транзакцию.
    // Кейпара самого минта подписывает транзакцию создания, поэтому
    // mintAuthority нередко равен минту — как «создатель» это мусор.
    const creator =
      typeof authority === "string" && authority !== mint && signers.has(authority)
        ? authority
        : payer;
    if (creator === mint) return;
    out.push({ mint, creator, launchpad, slot: tx.slot, blockTime });
  };

  tx.transaction.message.instructions.forEach(scan);
  for (const inner of tx.meta.innerInstructions ?? []) inner.instructions.forEach(scan);

  return out;
}

const LAUNCHPADS: [string, string][] = [
  ["6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P", "pumpfun"],
  ["pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA", "pumpswap"],
  ["675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8", "raydium_amm"],
  ["CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK", "raydium_clmm"],
  ["LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo", "meteora_dlmm"],
  ["cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG", "meteora_damm"],
];

/** По какой площадке шёл запуск — по набору программ в транзакции. */
function launchpadOf(programs: Set<string>): string {
  for (const [id, name] of LAUNCHPADS) if (programs.has(id)) return name;
  return "unknown";
}
