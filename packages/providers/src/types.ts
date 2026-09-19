/**
 * Граница между бесплатным и платным контуром.
 * Весь остальной код знает только эти интерфейсы, поэтому переход
 * "публичный RPC -> Helius/Yellowstone" — это смена одной строки в .env.
 */

export interface RpcRequestOptions {
  commitment?: "processed" | "confirmed" | "finalized";
  signal?: AbortSignal;
}

export interface BlockTransaction {
  signature: string;
  slot: number;
  blockTime: number | null;
  err: unknown | null;
  accountKeys: string[];
  /** подписанты в объявленном порядке; [0] — fee payer (возможно relayer) */
  signers: string[];
  /** программы, задействованные в транзакции (top-level + inner) */
  programIds: string[];
  logMessages: string[];
  /** Инструкции в порядке исполнения: top-level, затем inner каждой из них. */
  instructions: ParsedInstruction[];
  preBalances: bigint[];
  postBalances: bigint[];
  preTokenBalances: TokenBalance[];
  postTokenBalances: TokenBalance[];
  feeLamports: bigint;
  raw: unknown;
}

export interface ParsedInstruction {
  /** сквозной индекс: совпадает с ix_index в trade/transfer */
  index: number;
  programId: string;
  /** адреса аккаунтов инструкции в объявленном порядке */
  accounts: string[];
  /** сырые данные инструкции, base58 как отдаёт RPC */
  data: string;
  /** false у top-level, true у inner */
  isInner: boolean;
  /** индекс родительской top-level инструкции */
  outerIndex: number;
}

export interface TokenBalance {
  accountIndex: number;
  mint: string;
  owner: string | null;
  amount: bigint;
  decimals: number;
}

export interface RpcProvider {
  readonly name: string;
  readonly isPaid: boolean;
  getSlot(opts?: RpcRequestOptions): Promise<number>;
  getBlock(slot: number, opts?: RpcRequestOptions): Promise<BlockTransaction[] | null>;
  getSignaturesForAddress(
    address: string,
    opts?: RpcRequestOptions & { limit?: number; before?: string; until?: string },
  ): Promise<{ signature: string; slot: number; blockTime: number | null; err: unknown }[]>;
  getTransaction(signature: string, opts?: RpcRequestOptions): Promise<BlockTransaction | null>;
  getBalance(address: string, opts?: RpcRequestOptions): Promise<bigint>;
  /** сырые данные аккаунта в base64; нужно для проверки mint/freeze authority */
  getAccountInfoBase64(address: string, opts?: RpcRequestOptions): Promise<string | null>;
  /** балансы токенов кошелька: сверка состояния при старте исполнителя */
  getTokenBalances(owner: string, opts?: RpcRequestOptions): Promise<{ mint: string; amount: bigint; decimals: number }[]>;
  sendRawTransaction(base64Tx: string, opts?: { skipPreflight?: boolean; maxRetries?: number }): Promise<string>;
  getSignatureStatus(signature: string): Promise<"pending" | "confirmed" | "failed" | "unknown">;
}

export interface StreamFilter {
  /** адреса, любое упоминание которых нас интересует (кластеры, программы) */
  accountInclude: string[];
}

export interface TxStream {
  readonly name: string;
  readonly isPaid: boolean;
  /** Асинхронный итератор транзакций. Реализация сама решает, как их добыть. */
  subscribe(filter: StreamFilter, signal?: AbortSignal): AsyncIterable<BlockTransaction>;
  /** Обновление списка адресов без разрыва стрима, если провайдер умеет. */
  updateFilter(filter: StreamFilter): Promise<void>;
  /** Отставание от головы цепи — ключевая метрика раздела 4 и авто-kill-switch. */
  lagSlots(): number;
  close(): Promise<void>;
}
