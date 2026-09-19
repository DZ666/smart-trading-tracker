import { RateLimiter } from "./rate-limiter.js";
import type { BlockTransaction, RpcProvider, RpcRequestOptions, TokenBalance } from "../types.js";

interface RpcError { code: number; message: string }

/**
 * Бесплатный контур: обычный JSON-RPC узел (публичный или свой).
 * Тот же класс обслуживает Helius — отличается только URL с ключом,
 * поэтому платный модуль не требует отдельной реализации парсинга.
 */
export class JsonRpcProvider implements RpcProvider {
  readonly name: string;
  readonly isPaid: boolean;
  private readonly limiter: RateLimiter;
  private id = 0;

  constructor(
    private readonly url: string,
    opts: { maxRps?: number; name?: string; isPaid?: boolean } = {},
  ) {
    this.limiter = new RateLimiter(opts.maxRps ?? 4);
    this.name = opts.name ?? "json-rpc";
    this.isPaid = opts.isPaid ?? false;
  }

  private async call<T>(method: string, params: unknown[], signal?: AbortSignal): Promise<T> {
    const maxAttempts = 5;
    let lastErr: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      await this.limiter.take();
      try {
        const res = await fetch(this.url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: ++this.id, method, params }),
          ...(signal ? { signal } : {}),
        });
        if (res.status === 429 || res.status >= 500) {
          throw new Error(`rpc http ${res.status}`);
        }
        const body = (await res.json()) as { result?: T; error?: RpcError };
        if (body.error) {
          // -32009/-32004: слот пропущен или ещё не доступен — не ретраим.
          if (body.error.code === -32009 || body.error.code === -32007) {
            throw new SkippedSlotError(body.error.message);
          }
          throw new Error(`rpc ${method}: ${body.error.message}`);
        }
        return body.result as T;
      } catch (err) {
        if (err instanceof SkippedSlotError) throw err;
        lastErr = err;
        if (attempt === maxAttempts) break;
        await new Promise((r) => setTimeout(r, 250 * 2 ** (attempt - 1)));
      }
    }
    throw new Error(`rpc ${method} failed after ${maxAttempts} attempts: ${String(lastErr)}`);
  }

  async getSlot(opts: RpcRequestOptions = {}): Promise<number> {
    return this.call<number>("getSlot", [{ commitment: opts.commitment ?? "confirmed" }], opts.signal);
  }

  async getBalance(address: string, opts: RpcRequestOptions = {}): Promise<bigint> {
    const r = await this.call<{ value: number }>(
      "getBalance",
      [address, { commitment: opts.commitment ?? "confirmed" }],
      opts.signal,
    );
    return BigInt(r.value);
  }

  async getBlock(slot: number, opts: RpcRequestOptions = {}): Promise<BlockTransaction[] | null> {
    try {
      const block = await this.call<RawBlock | null>(
        "getBlock",
        [
          slot,
          {
            encoding: "json",
            transactionDetails: "full",
            maxSupportedTransactionVersion: 0,
            rewards: false,
            commitment: opts.commitment ?? "confirmed",
          },
        ],
        opts.signal,
      );
      if (!block) return null;
      return (block.transactions ?? [])
        .filter((tx) => tx.meta?.err == null) // failed отбрасываем сразу (раздел 4)
        .map((tx) => normalize(tx, slot, block.blockTime ?? null));
    } catch (err) {
      if (err instanceof SkippedSlotError) return null;
      throw err;
    }
  }

  async getTransaction(signature: string, opts: RpcRequestOptions = {}): Promise<BlockTransaction | null> {
    const tx = await this.call<RawTx | null>(
      "getTransaction",
      [signature, { encoding: "json", maxSupportedTransactionVersion: 0, commitment: opts.commitment ?? "confirmed" }],
      opts.signal,
    );
    if (!tx) return null;
    return normalize(tx, tx.slot ?? 0, tx.blockTime ?? null);
  }

  async getSignaturesForAddress(
    address: string,
    opts: RpcRequestOptions & { limit?: number; before?: string; until?: string } = {},
  ) {
    const params: Record<string, unknown> = { limit: opts.limit ?? 1000 };
    if (opts.before) params["before"] = opts.before;
    if (opts.until) params["until"] = opts.until;
    return this.call<{ signature: string; slot: number; blockTime: number | null; err: unknown }[]>(
      "getSignaturesForAddress",
      [address, params],
      opts.signal,
    );
  }
}

export class SkippedSlotError extends Error {}

interface RawBlock { blockTime?: number | null; transactions?: RawTx[] }
interface RawTx {
  slot?: number;
  blockTime?: number | null;
  transaction: { signatures: string[]; message: { accountKeys: string[]; instructions: { programIdIndex: number }[] } };
  meta: {
    err: unknown;
    fee: number;
    preBalances: number[];
    postBalances: number[];
    preTokenBalances?: RawTokenBalance[];
    postTokenBalances?: RawTokenBalance[];
    logMessages?: string[];
    loadedAddresses?: { writable: string[]; readonly: string[] };
    innerInstructions?: { instructions: { programIdIndex: number }[] }[];
  } | null;
}
interface RawTokenBalance {
  accountIndex: number;
  mint: string;
  owner?: string;
  uiTokenAmount: { amount: string; decimals: number };
}

function mapTokenBalances(list: RawTokenBalance[] | undefined): TokenBalance[] {
  return (list ?? []).map((b) => ({
    accountIndex: b.accountIndex,
    mint: b.mint,
    owner: b.owner ?? null,
    amount: BigInt(b.uiTokenAmount.amount),
    decimals: b.uiTokenAmount.decimals,
  }));
}

function normalize(tx: RawTx, slot: number, blockTime: number | null): BlockTransaction {
  const keys = [
    ...tx.transaction.message.accountKeys,
    ...(tx.meta?.loadedAddresses?.writable ?? []),
    ...(tx.meta?.loadedAddresses?.readonly ?? []),
  ];
  const programIdx = new Set<number>();
  for (const ix of tx.transaction.message.instructions) programIdx.add(ix.programIdIndex);
  for (const inner of tx.meta?.innerInstructions ?? []) {
    for (const ix of inner.instructions) programIdx.add(ix.programIdIndex);
  }
  return {
    signature: tx.transaction.signatures[0] ?? "",
    slot: tx.slot ?? slot,
    blockTime: tx.blockTime ?? blockTime,
    err: tx.meta?.err ?? null,
    accountKeys: keys,
    programIds: [...programIdx].map((i) => keys[i]).filter((k): k is string => Boolean(k)),
    logMessages: tx.meta?.logMessages ?? [],
    preBalances: (tx.meta?.preBalances ?? []).map((n) => BigInt(n)),
    postBalances: (tx.meta?.postBalances ?? []).map((n) => BigInt(n)),
    preTokenBalances: mapTokenBalances(tx.meta?.preTokenBalances),
    postTokenBalances: mapTokenBalances(tx.meta?.postTokenBalances),
    feeLamports: BigInt(tx.meta?.fee ?? 0),
    raw: tx,
  };
}
