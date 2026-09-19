import { RateLimiter } from "./rate-limiter.js";
import type { BlockTransaction, ParsedInstruction, RpcProvider, RpcRequestOptions, TokenBalance } from "../types.js";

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

  /** Хост без ключа: сам ключ в логи попадать не должен. */
  private host(): string {
    try {
      return new URL(this.url).host;
    } catch {
      return "rpc";
    }
  }

  /**
   * Копия провайдера с другой скоростью. Нужна инструментам, которые
   * ходят в тот же узел параллельно с сервисами и не должны отъедать
   * их лимит.
   */
  withRateLimit(maxRps: number): JsonRpcProvider {
    return new JsonRpcProvider(this.url, { maxRps, name: this.name, isPaid: this.isPaid });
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
        if (res.status === 429) {
          // Узел просит притормозить. Уважаем Retry-After, если он есть,
          // и снижаем скорость: продолжать долбить в том же темпе —
          // гарантированный способ не получить данные вообще.
          const retryAfter = Number(res.headers.get("retry-after")) * 1000;
          this.limiter.penalize(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined);
          throw new RateLimitedError(`rpc http 429 (${method})`);
        }
        if (res.status === 401 || res.status === 403) {
          throw new BadEndpointError(
            `${this.host()} ответил ${res.status}: ключ неверный, истёк или не даёт доступа к этому методу`,
          );
        }
        if (res.status >= 500) {
          throw new Error(`rpc http ${res.status}`);
        }

        // Самая частая ошибка настройки: в RPC_HTTP_URL указан сайт
        // провайдера, а не его RPC-эндпоинт. Сайт отвечает HTML, а под
        // Cloudflare — ещё и 429, и это выглядит как лимит узла, хотя
        // узла там нет вовсе. Ловим по content-type, пока не поздно.
        const contentType = res.headers.get("content-type") ?? "";
        if (!contentType.includes("json")) {
          const head = (await res.text()).slice(0, 80).replace(/\s+/g, " ");
          throw new BadEndpointError(
            `${this.host()} вернул не JSON (content-type: ${contentType || "нет"}): «${head}». ` +
              `Похоже, в RPC_HTTP_URL указан сайт провайдера вместо RPC-эндпоинта.`,
          );
        }

        const body = (await res.json()) as { result?: T; error?: RpcError };
        if (body.error) {
          // -32009/-32004: слот пропущен или ещё не доступен — не ретраим.
          if (body.error.code === -32009 || body.error.code === -32007) {
            throw new SkippedSlotError(body.error.message);
          }
          throw new Error(`rpc ${method}: ${body.error.message}`);
        }
        this.limiter.reward();
        return body.result as T;
      } catch (err) {
        if (err instanceof SkippedSlotError) throw err;
        if (err instanceof BadEndpointError) throw err;
        lastErr = err;
        // На 429 долго перебирать попытки внутри одного вызова вредно:
        // темп уже снижен лимитером глобально, а вызывающий код в это
        // время стоит. Быстро отдаём ошибку — пусть пропустит слот и
        // идёт дальше, лимитер сам выдержит паузу перед следующим.
        const rateLimited = err instanceof RateLimitedError;
        if (attempt >= (rateLimited ? 2 : maxAttempts)) break;
        await new Promise((r) => setTimeout(r, (rateLimited ? 200 : 250) * 2 ** (attempt - 1)));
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
            maxSupportedTransactionVersion: 1,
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
      [signature, { encoding: "json", maxSupportedTransactionVersion: 1, commitment: opts.commitment ?? "confirmed" }],
      opts.signal,
    );
    if (!tx) return null;
    return normalize(tx, tx.slot ?? 0, tx.blockTime ?? null);
  }

  async getAccountInfoBase64(address: string, opts: RpcRequestOptions = {}): Promise<string | null> {
    const r = await this.call<{ value: { data: [string, string] } | null }>(
      "getAccountInfo",
      [address, { encoding: "base64", commitment: opts.commitment ?? "confirmed" }],
      opts.signal,
    );
    return r.value?.data[0] ?? null;
  }

  async getTokenBalances(
    owner: string,
    opts: RpcRequestOptions = {},
  ): Promise<{ mint: string; amount: bigint; decimals: number }[]> {
    const r = await this.call<{
      value: { account: { data: { parsed: { info: { mint: string; tokenAmount: { amount: string; decimals: number } } } } } }[];
    }>(
      "getTokenAccountsByOwner",
      [
        owner,
        { programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" },
        { encoding: "jsonParsed", commitment: opts.commitment ?? "confirmed" },
      ],
      opts.signal,
    );
    return (r.value ?? []).map((a) => ({
      mint: a.account.data.parsed.info.mint,
      amount: BigInt(a.account.data.parsed.info.tokenAmount.amount),
      decimals: a.account.data.parsed.info.tokenAmount.decimals,
    }));
  }

  async sendRawTransaction(
    base64Tx: string,
    opts: { skipPreflight?: boolean; maxRetries?: number } = {},
  ): Promise<string> {
    return this.call<string>("sendTransaction", [
      base64Tx,
      {
        encoding: "base64",
        skipPreflight: opts.skipPreflight ?? true,
        maxRetries: opts.maxRetries ?? 0,
        preflightCommitment: "confirmed",
      },
    ]);
  }

  async getSignatureStatus(signature: string): Promise<"pending" | "confirmed" | "failed" | "unknown"> {
    const r = await this.call<{ value: ({ confirmationStatus: string; err: unknown } | null)[] }>(
      "getSignatureStatuses",
      [[signature], { searchTransactionHistory: false }],
    );
    const st = r.value?.[0];
    if (!st) return "unknown";
    if (st.err) return "failed";
    return st.confirmationStatus === "processed" ? "pending" : "confirmed";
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

/** Отделяем «узел перегружен» от настоящих ошибок: реакция на них разная. */
export class RateLimitedError extends Error {}

/**
 * Эндпоинт настроен неправильно: не тот адрес, битый ключ.
 * Ретраить бессмысленно — повторение не исправит конфиг, а сообщение
 * должно дойти до человека сразу, а не утонуть в пяти попытках.
 */
export class BadEndpointError extends Error {}

interface RawBlock { blockTime?: number | null; transactions?: RawTx[] }
interface RawTx {
  slot?: number;
  blockTime?: number | null;
  transaction: {
    signatures: string[];
    message: {
      accountKeys: string[];
      instructions: RawIx[];
      header?: { numRequiredSignatures: number };
    };
  };
  meta: {
    err: unknown;
    fee: number;
    preBalances: number[];
    postBalances: number[];
    preTokenBalances?: RawTokenBalance[];
    postTokenBalances?: RawTokenBalance[];
    logMessages?: string[];
    loadedAddresses?: { writable: string[]; readonly: string[] };
    innerInstructions?: { index: number; instructions: RawIx[] }[];
  } | null;
}
interface RawIx {
  programIdIndex: number;
  accounts?: number[];
  data?: string;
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
  const key = (i: number): string => keys[i] ?? "";
  const innerByOuter = new Map<number, RawIx[]>();
  for (const group of tx.meta?.innerInstructions ?? []) {
    innerByOuter.set(group.index, group.instructions);
  }

  // Сквозная нумерация: top-level инструкция, сразу за ней её inner.
  // Этот index уходит в ix_index и обеспечивает идемпотентность записи.
  const instructions: ParsedInstruction[] = [];
  const programIdx = new Set<number>();
  let cursor = 0;
  tx.transaction.message.instructions.forEach((ix, outer) => {
    programIdx.add(ix.programIdIndex);
    instructions.push({
      index: cursor++,
      programId: key(ix.programIdIndex),
      accounts: (ix.accounts ?? []).map(key),
      data: ix.data ?? "",
      isInner: false,
      outerIndex: outer,
    });
    for (const inner of innerByOuter.get(outer) ?? []) {
      programIdx.add(inner.programIdIndex);
      instructions.push({
        index: cursor++,
        programId: key(inner.programIdIndex),
        accounts: (inner.accounts ?? []).map(key),
        data: inner.data ?? "",
        isInner: true,
        outerIndex: outer,
      });
    }
  });
  return {
    signature: tx.transaction.signatures[0] ?? "",
    slot: tx.slot ?? slot,
    blockTime: tx.blockTime ?? blockTime,
    err: tx.meta?.err ?? null,
    accountKeys: keys,
    signers: tx.transaction.message.accountKeys.slice(
      0,
      tx.transaction.message.header?.numRequiredSignatures ?? 1,
    ),
    programIds: [...programIdx].map((i) => keys[i]).filter((k): k is string => Boolean(k)),
    logMessages: tx.meta?.logMessages ?? [],
    instructions,
    preBalances: (tx.meta?.preBalances ?? []).map((n) => BigInt(n)),
    postBalances: (tx.meta?.postBalances ?? []).map((n) => BigInt(n)),
    preTokenBalances: mapTokenBalances(tx.meta?.preTokenBalances),
    postTokenBalances: mapTokenBalances(tx.meta?.postTokenBalances),
    feeLamports: BigInt(tx.meta?.fee ?? 0),
    raw: tx,
  };
}
