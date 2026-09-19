import { test } from "node:test";
import assert from "node:assert/strict";
import { PROGRAM_IDS, SYSTEM_ADDRESSES } from "@stt/core";
import type { BlockTransaction, ParsedInstruction } from "@stt/providers";
import { decodeBase58, encodeBase58 } from "./base58.ts";
import { anchorDiscriminator } from "./anchor.ts";
import { ANCHOR_EVENT_CPI, DISC } from "./discriminators.ts";
import { decodeTransaction } from "./decode.ts";

const MINT = "MintAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const TRADER = "TraderBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const RELAYER = "RelayerCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC";
const TOKEN_ACCOUNT = "TokAcctDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD";
const TOKEN_ACCOUNT_2 = "TokAcctEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE";
const OTHER = "OtherFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF";

function u64le(v: bigint): number[] {
  const out: number[] = [];
  for (let i = 0; i < 8; i++) out.push(Number((v >> BigInt(8 * i)) & 0xffn));
  return out;
}

function ixData(disc: Uint8Array, extra: number[] = []): string {
  return encodeBase58(new Uint8Array([...disc, ...extra]));
}

function tx(over: Partial<BlockTransaction> & { instructions: ParsedInstruction[] }): BlockTransaction {
  return {
    signature: "sig1",
    slot: 100,
    blockTime: 1_750_000_000,
    err: null,
    accountKeys: [TRADER, MINT, TOKEN_ACCOUNT],
    signers: [TRADER],
    programIds: [],
    logMessages: [],
    preBalances: [],
    postBalances: [],
    preTokenBalances: [],
    postTokenBalances: [],
    feeLamports: 5_000n,
    raw: null,
    ...over,
  };
}

test("base58 round-trip, включая ведущие нули", () => {
  const bytes = new Uint8Array([0, 0, 1, 2, 250, 255]);
  assert.deepEqual(decodeBase58(encodeBase58(bytes)), bytes);
});

test("дискриминатор Anchor стабилен", () => {
  assert.deepEqual(anchorDiscriminator("buy"), DISC.PUMP_BUY);
  assert.notDeepEqual([...DISC.PUMP_BUY], [...DISC.PUMP_SELL]);
});

test("покупка на pump.fun: суммы берутся из балансов, а не из аргументов", () => {
  const t = tx({
    accountKeys: [TRADER, MINT, TOKEN_ACCOUNT],
    preBalances: [1_000_000_000n, 0n, 0n],
    postBalances: [499_995_000n, 0n, 0n], // 0.5 SOL ушло + 5000 комиссия
    preTokenBalances: [],
    postTokenBalances: [
      { accountIndex: 2, mint: MINT, owner: TRADER, amount: 1_000_000n, decimals: 6 },
    ],
    instructions: [
      {
        index: 0,
        programId: PROGRAM_IDS.PUMP_FUN,
        // в аргументах лежит max_sol_cost 1 SOL — намеренно врущее значение
        accounts: ["global", "fee", MINT, "curve", "assoc", TOKEN_ACCOUNT, TRADER],
        data: ixData(DISC.PUMP_BUY, [...u64le(1_000_000n), ...u64le(1_000_000_000n)]),
        isInner: false,
        outerIndex: 0,
      },
    ],
  });

  const d = decodeTransaction(t);
  assert.equal(d.swaps.length, 1);
  const s = d.swaps[0]!;
  assert.equal(s.side, "buy");
  assert.equal(s.wallet, TRADER);
  assert.equal(s.mint, MINT);
  assert.equal(s.solLamports, 500_000_000n); // не 1 SOL из аргумента
  assert.equal(s.tokenAmount, 1_000_000n);
  assert.equal(s.fromBalances, true);
});

test("продажа: направление определяется знаком дельты токена", () => {
  const t = tx({
    preBalances: [1_000_000_000n, 0n, 0n],
    postBalances: [1_699_995_000n, 0n, 0n],
    preTokenBalances: [{ accountIndex: 2, mint: MINT, owner: TRADER, amount: 1_000_000n, decimals: 6 }],
    postTokenBalances: [{ accountIndex: 2, mint: MINT, owner: TRADER, amount: 0n, decimals: 6 }],
    instructions: [
      {
        index: 0,
        programId: PROGRAM_IDS.PUMP_FUN,
        accounts: ["global", "fee", MINT, "curve", "assoc", TOKEN_ACCOUNT, TRADER],
        data: ixData(DISC.PUMP_SELL, [...u64le(1_000_000n), ...u64le(0n)]),
        isInner: false,
        outerIndex: 0,
      },
    ],
  });
  const s = decodeTransaction(t).swaps[0]!;
  assert.equal(s.side, "sell");
  assert.equal(s.solLamports, 700_000_000n);
});

test("relayer платит комиссию — торгует второй подписант", () => {
  const t = tx({
    accountKeys: [RELAYER, TRADER, MINT, TOKEN_ACCOUNT],
    signers: [RELAYER, TRADER],
    preBalances: [10_000_000n, 1_000_000_000n, 0n, 0n],
    postBalances: [9_990_000n, 900_000_000n, 0n, 0n],
    postTokenBalances: [{ accountIndex: 3, mint: MINT, owner: TRADER, amount: 500n, decimals: 6 }],
    instructions: [
      {
        index: 0,
        programId: PROGRAM_IDS.PUMP_FUN,
        accounts: ["global", "fee", MINT, "curve", "assoc", TOKEN_ACCOUNT, TRADER],
        data: ixData(DISC.PUMP_BUY, [...u64le(500n), ...u64le(100_000_000n)]),
        isInner: false,
        outerIndex: 0,
      },
    ],
  });
  const s = decodeTransaction(t).swaps[0]!;
  assert.equal(s.wallet, TRADER);
  assert.equal(s.solLamports, 100_000_000n);
});

function initMintIx(index: number, mint: string) {
  return {
    index,
    programId: SYSTEM_ADDRESSES.TOKEN_PROGRAM,
    accounts: [mint],
    data: encodeBase58(new Uint8Array([20, 6])), // InitializeMint2
    isInner: false,
    outerIndex: index,
  };
}

test("create_v2: новая инструкция pump.fun распознаётся", () => {
  const t = tx({
    accountKeys: [TRADER, MINT],
    instructions: [
      initMintIx(0, MINT),
      {
        index: 1,
        programId: PROGRAM_IDS.PUMP_FUN,
        accounts: [MINT, "auth", "curve", TRADER],
        data: ixData(DISC.PUMP_CREATE_V2, [1, 0, 0, 0, 65, 1, 0, 0, 0, 66, 1, 0, 0, 0, 67]),
        isInner: false,
        outerIndex: 1,
      },
    ],
  });
  const d = decodeTransaction(t);
  assert.equal(d.creates.length, 1);
  assert.equal(d.creates[0]?.mint, MINT);
  assert.equal(d.creates[0]?.creator, TRADER);
  assert.equal(d.creates[0]?.detectedBy, "discriminator");
});

test("неизвестная инструкция создания ловится по InitializeMint", () => {
  // Так будет выглядеть create_v3, когда pump.fun выкатит его.
  const unknown = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const t = tx({
    accountKeys: [TRADER, MINT],
    instructions: [
      initMintIx(0, MINT),
      {
        index: 1,
        programId: PROGRAM_IDS.PUMP_FUN,
        accounts: ["global", "fee", MINT, TRADER],
        data: ixData(unknown),
        isInner: false,
        outerIndex: 1,
      },
    ],
  });
  const d = decodeTransaction(t);
  assert.equal(d.creates.length, 1, "запуск не должен потеряться из-за переименования");
  assert.equal(d.creates[0]?.mint, MINT);
  assert.equal(d.creates[0]?.creator, TRADER);
  assert.equal(d.creates[0]?.detectedBy, "structure");
});

test("InitializeMint без лончпада созданием не считается", () => {
  const t = tx({
    accountKeys: [TRADER, MINT],
    instructions: [initMintIx(0, MINT)],
  });
  assert.equal(decodeTransaction(t).creates.length, 0);
});

test("минт берётся из InitializeMint, а не из порядка аккаунтов", () => {
  // Аккаунты инструкции переставлены — так бывает при смене версии
  const t = tx({
    accountKeys: [TRADER, MINT],
    instructions: [
      initMintIx(0, MINT),
      {
        index: 1,
        programId: PROGRAM_IDS.PUMP_FUN,
        accounts: ["global", "fee", "curve", TRADER],
        data: ixData(DISC.PUMP_CREATE_V2),
        isInner: false,
        outerIndex: 1,
      },
    ],
  });
  assert.equal(decodeTransaction(t).creates[0]?.mint, MINT);
});

test("создание токена: mint и creator из аккаунтов инструкции", () => {
  const nameBytes = [4, 0, 0, 0, 68, 79, 71, 69]; // "DOGE"
  const symBytes = [3, 0, 0, 0, 68, 79, 71];
  const uriBytes = [1, 0, 0, 0, 120];
  const t = tx({
    instructions: [
      {
        index: 0,
        programId: PROGRAM_IDS.PUMP_FUN,
        accounts: [MINT, "auth", "curve", "assoc", "global", "mpl", "meta", TRADER],
        data: ixData(DISC.PUMP_CREATE, [...nameBytes, ...symBytes, ...uriBytes]),
        isInner: false,
        outerIndex: 0,
      },
    ],
  });
  const d = decodeTransaction(t);
  assert.equal(d.creates.length, 1);
  assert.deepEqual(
    { mint: d.creates[0]!.mint, creator: d.creates[0]!.creator, symbol: d.creates[0]!.symbol },
    { mint: MINT, creator: TRADER, symbol: "DOG" },
  );
});

test("SOL-трансфер даёт ребро funding", () => {
  const t = tx({
    accountKeys: [TRADER, OTHER],
    instructions: [
      {
        index: 0,
        programId: SYSTEM_ADDRESSES.SYSTEM_PROGRAM,
        accounts: [TRADER, OTHER],
        data: encodeBase58(new Uint8Array([2, 0, 0, 0, ...u64le(250_000_000n)])),
        isInner: false,
        outerIndex: 0,
      },
    ],
  });
  const d = decodeTransaction(t);
  assert.deepEqual(d.transfers, [
    { ixIndex: 0, src: TRADER, dst: OTHER, mint: "native", amount: 250_000_000n },
  ]);
});

test("токен-трансфер резолвит владельцев токен-аккаунтов", () => {
  const t = tx({
    accountKeys: [TRADER, TOKEN_ACCOUNT, TOKEN_ACCOUNT_2],
    preTokenBalances: [
      { accountIndex: 1, mint: MINT, owner: TRADER, amount: 100n, decimals: 6 },
      { accountIndex: 2, mint: MINT, owner: OTHER, amount: 0n, decimals: 6 },
    ],
    postTokenBalances: [
      { accountIndex: 1, mint: MINT, owner: TRADER, amount: 0n, decimals: 6 },
      { accountIndex: 2, mint: MINT, owner: OTHER, amount: 100n, decimals: 6 },
    ],
    instructions: [
      {
        index: 0,
        programId: SYSTEM_ADDRESSES.TOKEN_PROGRAM,
        accounts: [TOKEN_ACCOUNT, TOKEN_ACCOUNT_2, TRADER],
        data: encodeBase58(new Uint8Array([3, ...u64le(100n)])),
        isInner: false,
        outerIndex: 0,
      },
    ],
  });
  const d = decodeTransaction(t);
  assert.deepEqual(d.transfers, [{ ixIndex: 0, src: TRADER, dst: OTHER, mint: MINT, amount: 100n }]);
});

test("jito tip и priority fee вычленяются из комиссии", () => {
  const JITO = "96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5";
  const t = tx({
    accountKeys: [TRADER, JITO],
    preBalances: [1_000_000_000n, 0n],
    postBalances: [999_000_000n, 100_000n],
    feeLamports: 55_000n,
    instructions: [],
  });
  const d = decodeTransaction(t);
  assert.equal(d.jitoTipLamports, 100_000n);
  assert.equal(d.priorityFeeLamports, 50_000n);
});

test("buy_v2: новая версия инструкции торговли распознаётся", () => {
  const t = tx({
    accountKeys: [TRADER, MINT, TOKEN_ACCOUNT],
    preBalances: [1_000_000_000n, 0n, 0n],
    postBalances: [899_995_000n, 0n, 0n],
    postTokenBalances: [{ accountIndex: 2, mint: MINT, owner: TRADER, amount: 500n, decimals: 6 }],
    instructions: [
      {
        index: 0,
        programId: PROGRAM_IDS.PUMP_FUN,
        accounts: ["global", "fee", MINT, "curve", "assoc", TOKEN_ACCOUNT, TRADER],
        data: ixData(DISC.PUMP_BUY_V2, [...u64le(500n), ...u64le(100_000_000n)]),
        isInner: false,
        outerIndex: 0,
      },
    ],
  });
  const s = decodeTransaction(t).swaps[0];
  assert.equal(s?.side, "buy");
  assert.equal(s?.solLamports, 100_000_000n);
});

test("неизвестная инструкция торговли ловится по балансам", () => {
  const t = tx({
    accountKeys: [TRADER, MINT, TOKEN_ACCOUNT],
    preBalances: [1_000_000_000n, 0n, 0n],
    postBalances: [1_299_995_000n, 0n, 0n],
    preTokenBalances: [{ accountIndex: 2, mint: MINT, owner: TRADER, amount: 900n, decimals: 6 }],
    postTokenBalances: [{ accountIndex: 2, mint: MINT, owner: TRADER, amount: 0n, decimals: 6 }],
    instructions: [
      {
        index: 0,
        programId: PROGRAM_IDS.PUMP_FUN,
        accounts: ["global", "fee", MINT, TRADER],
        data: ixData(new Uint8Array([7, 7, 7, 7, 7, 7, 7, 7])),
        isInner: false,
        outerIndex: 0,
      },
    ],
  });
  const s = decodeTransaction(t).swaps[0];
  assert.equal(s?.side, "sell", "направление берётся из знака дельты токена");
  assert.equal(s?.solLamports, 300_000_000n);
});

test("служебные инструкции свопами не считаются", () => {
  for (const disc of [DISC.PUMP_EXTEND_ACCOUNT, DISC.PUMP_COLLECT_CREATOR_FEE, DISC.PUMP_SYNC_VOLUME_ACC]) {
    const t = tx({
      accountKeys: [TRADER, MINT, TOKEN_ACCOUNT],
      preBalances: [1_000_000_000n, 0n, 0n],
      postBalances: [1_000_500_000n, 0n, 0n],
      postTokenBalances: [{ accountIndex: 2, mint: MINT, owner: TRADER, amount: 10n, decimals: 6 }],
      instructions: [
        { index: 0, programId: PROGRAM_IDS.PUMP_FUN, accounts: [MINT, TRADER],
          data: ixData(disc), isInner: false, outerIndex: 0 },
      ],
    });
    assert.equal(decodeTransaction(t).swaps.length, 0, "сбор комиссии и бухгалтерия — не торговля");
  }
});

test("обёртка Anchor-события не считается свопом", () => {
  const t = tx({
    accountKeys: [TRADER, MINT, TOKEN_ACCOUNT],
    preBalances: [1_000_000_000n, 0n, 0n],
    postBalances: [900_000_000n, 0n, 0n],
    postTokenBalances: [{ accountIndex: 2, mint: MINT, owner: TRADER, amount: 100n, decimals: 6 }],
    instructions: [
      { index: 0, programId: PROGRAM_IDS.PUMP_FUN, accounts: ["evt"],
        data: ixData(ANCHOR_EVENT_CPI, [1, 2, 3]), isInner: true, outerIndex: 0 },
    ],
  });
  assert.equal(decodeTransaction(t).swaps.length, 0);
});
