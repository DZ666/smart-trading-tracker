import { PROGRAM_IDS, PROGRAM_TO_VENUE, SYSTEM_ADDRESSES, priceScaled, type Venue } from "@stt/core";
import type { BlockTransaction, ParsedInstruction, TokenBalance } from "@stt/providers";
import { BorshReader, matchesDiscriminator } from "./anchor.js";
import { decodeBase58 } from "./base58.js";
import { ANCHOR_EVENT_CPI, DISC, SPL_TOKEN_IX, SYSTEM_IX } from "./discriminators.js";

export interface DecodedCreate {
  ixIndex: number;
  mint: string;
  creator: string;
  launchpad: Venue;
  name: string;
  symbol: string;
  uri: string;
  /**
   * Как узнали о создании. "structure" означает, что дискриминатор
   * инструкции нам неизвестен, и токен опознан по InitializeMint —
   * сигнал, что лончпад выкатил новую версию и пора посмотреть,
   * какая инструкция появилась в diag.
   */
  detectedBy: "discriminator" | "structure";
}

export interface DecodedSwap {
  ixIndex: number;
  mint: string;
  wallet: string;
  side: "buy" | "sell";
  /** лампорты SOL, ушедшие/пришедшие кошельку, без учёта комиссии сети */
  solLamports: bigint;
  /** сырое количество токена (без деления на decimals) */
  tokenAmount: bigint;
  /** цена в SOL за единицу токена, масштабированное целое */
  priceSol: bigint;
  venue: Venue;
  /** true, если суммы взяты из балансов; false — из аргументов инструкции */
  fromBalances: boolean;
}

export interface DecodedTransfer {
  ixIndex: number;
  src: string;
  dst: string;
  /** 'native' для SOL */
  mint: string;
  amount: bigint;
}

export interface DecodedTx {
  signature: string;
  slot: number;
  blockTime: Date | null;
  feeLamports: bigint;
  priorityFeeLamports: bigint;
  jitoTipLamports: bigint;
  creates: DecodedCreate[];
  swaps: DecodedSwap[];
  transfers: DecodedTransfer[];
}

const JITO_TIPS = new Set([
  "96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5",
  "HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe",
  "Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY",
  "ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49",
  "DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh",
  "ADuUkR4vqLUMWXxW9gh6D6L8pMSawimctcNZ5pGwDcEt",
  "DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL",
  "3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT",
]);

const PUMP_CREATE_MINT_IX = 0;

/** SPL Token: теги инструкций инициализации минта. */
const SPL_INITIALIZE_MINT = 0;
const SPL_INITIALIZE_MINT2 = 20;

/**
 * Адреса минтов, которые родились в этой транзакции.
 *
 * Это структурный признак: токен не может появиться без InitializeMint
 * от SPL Token, как бы лончпад ни назвал свою инструкцию и сколько бы
 * раз он её ни переименовывал. Опора на дискриминатор остаётся быстрым
 * путём, а это — страховка от следующего create_v3.
 */
function initializedMints(tx: BlockTransaction): string[] {
  const mints: string[] = [];
  for (const ix of tx.instructions) {
    if (ix.programId !== SYSTEM_ADDRESSES.TOKEN_PROGRAM && ix.programId !== SYSTEM_ADDRESSES.TOKEN_2022) {
      continue;
    }
    let data: Uint8Array;
    try {
      data = decodeBase58(ix.data);
    } catch {
      continue;
    }
    const tag = data[0];
    if (tag !== SPL_INITIALIZE_MINT && tag !== SPL_INITIALIZE_MINT2) continue;
    const mint = ix.accounts[0];
    if (mint) mints.push(mint);
  }
  return mints;
}

interface BalanceIndex {
  /** владелец токен-аккаунта по его адресу */
  ownerOfTokenAccount: Map<string, { owner: string; mint: string }>;
  /** дельта токена по (owner|mint) */
  tokenDelta: Map<string, bigint>;
  /** дельта SOL по адресу */
  solDelta: Map<string, bigint>;
}

function buildBalanceIndex(tx: BlockTransaction): BalanceIndex {
  const ownerOfTokenAccount = new Map<string, { owner: string; mint: string }>();
  const pre = new Map<string, bigint>();
  const post = new Map<string, bigint>();

  const record = (list: TokenBalance[], into: Map<string, bigint>): void => {
    for (const b of list) {
      const addr = tx.accountKeys[b.accountIndex];
      if (addr && b.owner) ownerOfTokenAccount.set(addr, { owner: b.owner, mint: b.mint });
      if (!b.owner) continue;
      const key = `${b.owner}|${b.mint}`;
      into.set(key, (into.get(key) ?? 0n) + b.amount);
    }
  };
  record(tx.preTokenBalances, pre);
  record(tx.postTokenBalances, post);

  const tokenDelta = new Map<string, bigint>();
  for (const key of new Set([...pre.keys(), ...post.keys()])) {
    tokenDelta.set(key, (post.get(key) ?? 0n) - (pre.get(key) ?? 0n));
  }

  const solDelta = new Map<string, bigint>();
  for (let i = 0; i < tx.accountKeys.length; i++) {
    const addr = tx.accountKeys[i];
    if (!addr) continue;
    const before = tx.preBalances[i];
    const after = tx.postBalances[i];
    if (before === undefined || after === undefined) continue;
    solDelta.set(addr, after - before);
  }
  return { ownerOfTokenAccount, tokenDelta, solDelta };
}

/**
 * Раздел 4 ТЗ: wallet — первый подписант, но не fee payer при наличии relayer.
 * Если подписантов больше одного, платит обычно relayer, а торгует второй.
 */
function resolveTrader(tx: BlockTransaction, candidates: readonly string[]): string {
  const signers = tx.signers.length ? tx.signers : tx.accountKeys.slice(0, 1);
  const fromIx = candidates.find((a) => signers.includes(a));
  if (fromIx) return fromIx;
  if (signers.length > 1) return signers[1] as string;
  return signers[0] ?? "";
}

function jitoTip(tx: BlockTransaction, idx: BalanceIndex): bigint {
  let tip = 0n;
  for (const [addr, delta] of idx.solDelta) {
    if (JITO_TIPS.has(addr) && delta > 0n) tip += delta;
  }
  return tip;
}

/**
 * Priority fee = общая комиссия минус базовая (5000 лампортов на подпись).
 * Точное значение из ComputeBudget-инструкций требует их парсинга;
 * разница по факту небольшая, а формула устойчива к смене версий программы.
 */
function priorityFee(tx: BlockTransaction): bigint {
  const base = BigInt(Math.max(1, tx.signers.length)) * 5000n;
  return tx.feeLamports > base ? tx.feeLamports - base : 0n;
}

function decodeCreate(
  tx: BlockTransaction,
  ix: ParsedInstruction,
  data: Uint8Array,
  bornMints: readonly string[],
): DecodedCreate | null {
  const isCreate =
    matchesDiscriminator(data, DISC.PUMP_CREATE) || matchesDiscriminator(data, DISC.PUMP_CREATE_V2);
  if (!isCreate) return null;

  // Минт берём из InitializeMint, если он есть: порядок аккаунтов в
  // инструкции лончпада меняется вместе с её версией, а initialize
  // от SPL Token — нет.
  const mint = bornMints[0] ?? ix.accounts[PUMP_CREATE_MINT_IX];
  const creator = resolveTrader(tx, ix.accounts);
  if (!mint || !creator) return null;

  let name = "";
  let symbol = "";
  let uri = "";
  try {
    const r = new BorshReader(data);
    name = r.string();
    symbol = r.string();
    uri = r.string();
  } catch {
    // Аргументы могли поменяться в новой версии программы — сам факт
    // создания и mint важнее метаданных, поэтому не роняем разбор.
  }
  return { ixIndex: ix.index, mint, creator, launchpad: "pumpfun", name, symbol, uri, detectedBy: "discriminator" };
}

interface SwapHint {
  side: "buy" | "sell";
  venue: Venue;
}

/**
 * Инструкции pump.fun, которые торговлей не являются. Всё остальное,
 * что вызывает программа лончпада, считаем кандидатом в свопы: имена
 * инструкций меняются (buy -> buy_v2, create -> create_v2), а вот то,
 * что при свопе у трейдера меняются балансы SOL и токена, — нет.
 */
const PUMP_NON_SWAP: readonly Uint8Array[] = [
  ANCHOR_EVENT_CPI,
  DISC.PUMP_CREATE, DISC.PUMP_CREATE_V2, DISC.PUMP_MIGRATE,
  DISC.PUMP_EXTEND_ACCOUNT, DISC.PUMP_COLLECT_CREATOR_FEE, DISC.PUMP_COLLECT_CREATOR_FEE_V2,
  DISC.PUMP_CLOSE_VOLUME_ACC, DISC.PUMP_INIT_VOLUME_ACC, DISC.PUMP_SYNC_VOLUME_ACC,
];

function swapHint(ix: ParsedInstruction, data: Uint8Array): SwapHint | null {
  const venue = PROGRAM_TO_VENUE[ix.programId];
  if (!venue) return null;

  if (ix.programId === PROGRAM_IDS.PUMP_FUN || ix.programId === PROGRAM_IDS.PUMP_SWAP) {
    if (matchesDiscriminator(data, DISC.PUMP_BUY) || matchesDiscriminator(data, DISC.PUMP_BUY_V2)) {
      return { side: "buy", venue };
    }
    if (matchesDiscriminator(data, DISC.PUMP_SELL) || matchesDiscriminator(data, DISC.PUMP_SELL_V2)) {
      return { side: "sell", venue };
    }
    if (PUMP_NON_SWAP.some((d) => matchesDiscriminator(data, d))) return null;
    // Незнакомая инструкция лончпада: не отбрасываем, а проверяем по
    // балансам. Направление всё равно определяется знаком дельты токена,
    // так что дискриминатор тут был лишь подсказкой.
    return { side: "buy", venue };
  }

  // Raydium и Meteora — не Anchor-программы с общими именами инструкций,
  // поэтому направление и суммы берём из балансов: они не врут независимо
  // от версии программы.
  return { side: "buy", venue };
}

export function decodeTransaction(tx: BlockTransaction): DecodedTx {
  const idx = buildBalanceIndex(tx);
  const bornMints = initializedMints(tx);
  const creates: DecodedCreate[] = [];
  let launchpadIx: ParsedInstruction | null = null;
  const swaps: DecodedSwap[] = [];
  const transfers: DecodedTransfer[] = [];
  const seenSwapMints = new Set<string>();

  for (const ix of tx.instructions) {
    let data: Uint8Array;
    try {
      data = decodeBase58(ix.data);
    } catch {
      continue;
    }

    if (ix.programId === PROGRAM_IDS.PUMP_FUN) {
      launchpadIx ??= ix;
      const created = decodeCreate(tx, ix, data, bornMints);
      if (created) {
        creates.push(created);
        continue;
      }
    }

    const hint = swapHint(ix, data);
    if (hint) {
      const swap = buildSwap(tx, idx, ix, hint, seenSwapMints);
      if (swap) {
        swaps.push(swap);
        seenSwapMints.add(swap.mint);
      }
      continue;
    }

    const transfer = decodeTransfer(tx, idx, ix, data);
    if (transfer) transfers.push(transfer);
  }

  // Токен родился, лончпад в транзакции есть, а инструкцию мы не
  // узнали — значит, она переименована. Регистрируем создание по
  // структуре: пропустить запуск хуже, чем не узнать его метаданные.
  if (creates.length === 0 && bornMints.length > 0 && launchpadIx) {
    for (const mint of bornMints) {
      const creator = resolveTrader(tx, launchpadIx.accounts);
      if (!creator) continue;
      creates.push({
        ixIndex: launchpadIx.index,
        mint,
        creator,
        launchpad: "pumpfun",
        name: "",
        symbol: "",
        uri: "",
        detectedBy: "structure",
      });
    }
  }

  return {
    signature: tx.signature,
    slot: tx.slot,
    blockTime: tx.blockTime ? new Date(tx.blockTime * 1000) : null,
    feeLamports: tx.feeLamports,
    priorityFeeLamports: priorityFee(tx),
    jitoTipLamports: jitoTip(tx, idx),
    creates,
    swaps,
    transfers,
  };
}

function buildSwap(
  tx: BlockTransaction,
  idx: BalanceIndex,
  ix: ParsedInstruction,
  hint: SwapHint,
  seenMints: ReadonlySet<string>,
): DecodedSwap | null {
  const trader = resolveTrader(tx, ix.accounts);
  if (!trader) return null;

  // Ищем токен, по которому у трейдера изменился баланс в этой транзакции.
  let mint = "";
  let tokenDelta = 0n;
  for (const [key, delta] of idx.tokenDelta) {
    const [owner, m] = key.split("|");
    if (owner !== trader || !m || m === SYSTEM_ADDRESSES.WSOL) continue;
    if (delta === 0n) continue;
    if (seenMints.has(m)) continue;
    if (absBig(delta) > absBig(tokenDelta)) {
      mint = m;
      tokenDelta = delta;
    }
  }
  if (!mint || tokenDelta === 0n) return null;

  const side: "buy" | "sell" = tokenDelta > 0n ? "buy" : "sell";
  let solLamports = -(idx.solDelta.get(trader) ?? 0n);
  if (side === "sell") solLamports = -solLamports;
  // Комиссию сети платит fee payer; для него она попадает в дельту SOL.
  if (tx.signers[0] === trader) {
    solLamports = side === "buy" ? solLamports - tx.feeLamports : solLamports + tx.feeLamports;
  }
  // WSOL-обёртка: если торговля шла через wrapped SOL, дельта SOL нулевая.
  if (solLamports <= 0n) {
    const wsol = idx.tokenDelta.get(`${trader}|${SYSTEM_ADDRESSES.WSOL}`) ?? 0n;
    solLamports = side === "buy" ? -wsol : wsol;
  }
  if (solLamports <= 0n) return null;

  const tokenAmount = absBig(tokenDelta);
  return {
    ixIndex: ix.index,
    mint,
    wallet: trader,
    side,
    solLamports,
    tokenAmount,
    priceSol: priceScaled(solLamports, tokenAmount),
    venue: hint.venue,
    fromBalances: true,
  };
}

function decodeTransfer(
  tx: BlockTransaction,
  idx: BalanceIndex,
  ix: ParsedInstruction,
  data: Uint8Array,
): DecodedTransfer | null {
  // Раздел 5 ТЗ: SOL-трансферы дают рёбра funding, токен-трансферы —
  // подготовку к сливу через свежий кошелёк (раздел 8, правило выхода).
  if (ix.programId === SYSTEM_ADDRESSES.SYSTEM_PROGRAM) {
    if (data.length < 12) return null;
    const tag = data[0]! | (data[1]! << 8) | (data[2]! << 16) | (data[3]! << 24);
    if (tag !== SYSTEM_IX.TRANSFER) return null;
    let lamports = 0n;
    for (let i = 11; i >= 4; i--) lamports = (lamports << 8n) | BigInt(data[i] as number);
    const src = ix.accounts[0];
    const dst = ix.accounts[1];
    if (!src || !dst || lamports === 0n) return null;
    return { ixIndex: ix.index, src, dst, mint: "native", amount: lamports };
  }

  if (ix.programId === SYSTEM_ADDRESSES.TOKEN_PROGRAM || ix.programId === SYSTEM_ADDRESSES.TOKEN_2022) {
    const tag = data[0];
    if (tag !== SPL_TOKEN_IX.TRANSFER && tag !== SPL_TOKEN_IX.TRANSFER_CHECKED) return null;
    // transfer: [source, destination, authority]
    // transferChecked: [source, mint, destination, authority]
    const srcAccount = ix.accounts[0];
    const dstAccount = tag === SPL_TOKEN_IX.TRANSFER ? ix.accounts[1] : ix.accounts[2];
    if (!srcAccount || !dstAccount) return null;
    const srcInfo = idx.ownerOfTokenAccount.get(srcAccount);
    const dstInfo = idx.ownerOfTokenAccount.get(dstAccount);
    if (!srcInfo || !dstInfo) return null;
    let amount = 0n;
    const offset = 1;
    if (data.length >= offset + 8) {
      for (let i = offset + 7; i >= offset; i--) amount = (amount << 8n) | BigInt(data[i] as number);
    }
    if (amount === 0n) return null;
    return { ixIndex: ix.index, src: srcInfo.owner, dst: dstInfo.owner, mint: srcInfo.mint, amount };
  }

  void tx;
  return null;
}

function absBig(x: bigint): bigint {
  return x < 0n ? -x : x;
}
