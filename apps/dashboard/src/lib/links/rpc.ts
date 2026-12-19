/**
 * Тонкий JSON-RPC клиент для адресного обхода.
 *
 * Отдельный от индексера намеренно: индексер слушает accountInclude по
 * четырём DEX-программам, и обычные переводы SOL (System Program) в этот
 * фильтр не попадают в принципе — отсюда и пустой transfer. Здесь
 * источник другой: getSignaturesForAddress + getTransaction по адресу.
 *
 * Скорость упирается не в разбор, а в темп запросов, поэтому здесь три
 * механизма вместо одной паузы между вызовами:
 *
 *   1. Пул параллельных запросов. Строгая очередь упирается в круговую
 *      задержку: при RTT 200 мс больше пяти запросов в секунду не выйдет,
 *      сколько ни ставь в настройке.
 *   2. Ведро токенов на целевой темп. Держит средний RPS, но позволяет
 *      короткий всплеск, а не размазывает всё фиксированной паузой.
 *   3. Адаптивная реакция на лимит. Упёрлись в 429 — темп режется вдвое
 *      и весь пул встаёт на паузу; дальше темп сам ползёт обратно вверх.
 *      Так обход не падает на лимите и не требует ручного подбора RPS.
 */

const DEFAULT_RPC = "https://api.mainnet-beta.solana.com";

const numEnv = (name: string, fallback: number): number => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};

const rpcUrl = (): string => process.env.RPC_HTTP_URL ?? DEFAULT_RPC;

/** Потолок темпа: к нему лимитер возвращается после отката. */
const targetRps = (): number => numEnv("RPC_MAX_RPS", 2);
/** Сколько запросов держим в воздухе одновременно. */
const maxInFlight = (): number => Math.max(1, Math.round(numEnv("RPC_MAX_INFLIGHT", 8)));
/**
 * Потолок батча, названный самим провайдером в ответе на слишком
 * большую пачку. Живёт в globalThis вместе с лимитером: подобрать его
 * один раз на процесс дешевле, чем ловить ту же ошибку на каждом адресе.
 */
declare global {
  // eslint-disable-next-line no-var
  var __sttRpcBatchCap: number | undefined;
}

/** Сколько вызовов упаковываем в один POST. */
export const batchSize = (): number =>
  Math.max(1, Math.min(
    Math.round(numEnv("RPC_BATCH_SIZE", 10)),
    globalThis.__sttRpcBatchCap ?? Number.MAX_SAFE_INTEGER,
  ));

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Потолок ожидания ответа. Без него молчащий узел навсегда занимает слот пула. */
const requestTimeoutMs = (): number => numEnv("RPC_TIMEOUT_MS", 30_000);
/** Сколько ждём свободный слот, прежде чем признать пул мёртвым. */
const ACQUIRE_TIMEOUT_MS = 90_000;
/**
 * Потолок страниц истории на адрес. Провайдер может резать страницу до
 * десятка записей, так что счёт идёт на десятки запросов; потолок нужен
 * только как защита от бесконечного листания.
 */
const MAX_SIGNATURE_PAGES = 300;

export class RpcError extends Error {
  constructor(message: string, readonly rateLimited = false) {
    super(message);
    this.name = "RpcError";
  }
}

export interface RpcStats {
  calls: number;
  requests: number;
  rateLimitHits: number;
  rate: number;
  inFlight: number;
  /** Сколько миллисекунд осталось отстаиваться; 0 — работаем. */
  coolingMs: number;
}

declare global {
  // eslint-disable-next-line no-var
  var __sttRpcStats: RpcStats | undefined;
}

/**
 * Счётчики живут в globalThis вместе с лимитером.
 *
 * Иначе hot-reload в dev даёт новый экземпляр модуля с новым объектом
 * счётчиков, а лимитер из globalThis продолжает писать в старый — и
 * интерфейс показывает нули при работающем обходе.
 */
export const stats: RpcStats = (globalThis.__sttRpcStats ??= {
  calls: 0, requests: 0, rateLimitHits: 0,
  rate: 0, inFlight: 0, coolingMs: 0,
});

/**
 * Ведро токенов с плавающим темпом.
 *
 * Темп общий на процесс: обходов одновременно единицы, и делить лимит
 * провайдера между ними правильнее, чем давать каждому полный.
 */
class Limiter {
  private tokens = 0;
  private rate = targetRps();
  private lastRefill = Date.now();
  private inFlight = 0;
  private cooldownUntil = 0;
  private okSinceTrouble = 0;
  private lastTrouble = 0;

  private refill(): void {
    const now = Date.now();
    this.tokens = Math.min(this.rate, this.tokens + ((now - this.lastRefill) / 1000) * this.rate);
    this.lastRefill = now;
  }

  private publish(): void {
    stats.rate = Math.round(this.rate * 10) / 10;
    stats.inFlight = this.inFlight;
    stats.coolingMs = Math.max(0, this.cooldownUntil - Date.now());
  }

  async acquire(): Promise<void> {
    const deadline = Date.now() + ACQUIRE_TIMEOUT_MS;
    for (;;) {
      const wait = this.cooldownUntil - Date.now();
      if (wait > 0) {
        this.publish();
        await sleep(Math.min(wait, 500));
        continue;
      }
      if (this.inFlight >= maxInFlight()) {
        // Ждать свободный слот — нормально, ждать его полторы минуты —
        // нет: значит слоты заняты запросами, которые уже не вернутся.
        // Лучше сказать об этом, чем молча стоять с нулями на экране.
        if (Date.now() > deadline) {
          this.inFlight = 0;
          this.publish();
          throw new RpcError("пул запросов завис — слоты сброшены, повторите анализ");
        }
        this.publish();
        await sleep(25);
        continue;
      }
      this.refill();
      if (this.tokens >= 1) {
        this.tokens -= 1;
        this.inFlight++;
        this.publish();
        return;
      }
      await sleep(Math.max(10, Math.ceil(1000 / this.rate / 4)));
    }
  }

  release(): void {
    this.inFlight = Math.max(0, this.inFlight - 1);
    this.publish();
  }

  /** Упёрлись в лимит: отстояться и сбавить темп. */
  trouble(attempt: number): number {
    stats.rateLimitHits++;
    this.okSinceTrouble = 0;
    this.lastTrouble = Date.now();
    this.rate = Math.max(1, this.rate / 2);
    const pause = Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5));
    this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + pause);
    this.tokens = 0;
    this.publish();
    return pause;
  }

  /**
   * Возврат к целевому темпу после затишья. Плавно, а не скачком:
   * резкий возврат снова выбьет лимит и уронит темп ещё раз.
   *
   * Шаг даём и по числу удачных вызовов, и по времени без 429. Только
   * по счётчику восстановление не работало: от 1 до 10 нужно больше
   * двухсот чистых вызовов подряд, а один 429 обнулял счётчик — темп
   * так и оставался на полу до перезапуска процесса.
   */
  ok(): void {
    const max = targetRps();
    if (this.rate >= max) return;
    this.okSinceTrouble++;
    const quietMs = Date.now() - this.lastTrouble;
    if (this.okSinceTrouble < 8 && quietMs < RECOVER_QUIET_MS) return;
    this.okSinceTrouble = 0;
    this.lastTrouble = Date.now();
    this.rate = Math.min(max, this.rate * 1.5);
    this.publish();
  }

  /**
   * Новый запуск начинает с целевого темпа. Лимитер живёт на globalThis
   * и переживает запуски: без сброса один неудачный обход держал темп
   * на полу для всех следующих.
   */
  reset(): void {
    this.rate = targetRps();
    this.cooldownUntil = 0;
    this.okSinceTrouble = 0;
    this.lastTrouble = 0;
    this.tokens = 0;
    this.publish();
  }
}

/** Без 429 столько миллисекунд — можно прибавлять темп. */
const RECOVER_QUIET_MS = 5_000;

declare global {
  // eslint-disable-next-line no-var
  var __sttRpcLimiter: Limiter | undefined;
}
const limiter = (): Limiter => (globalThis.__sttRpcLimiter ??= new Limiter());

/** Сбросить темп к целевому — вызывается в начале каждого обхода. */
export const resetRateLimit = (): void => limiter().reset();

interface RpcRequest {
  method: string;
  params: unknown[];
}

interface RpcReply<T> {
  id: number;
  result?: T;
  error?: { code: number; message: string };
}

let nextId = 1;

/**
 * Один POST с пачкой вызовов. Возвращает результаты в порядке запросов;
 * на месте вызова с ошибкой — сама ошибка, а не исключение: одна битая
 * транзакция не должна ронять всю пачку.
 */
async function send<T>(requests: RpcRequest[], attempt = 0): Promise<(T | RpcError)[]> {
  if (requests.length === 0) return [];

  const ids = requests.map(() => nextId++);
  const body = JSON.stringify(
    requests.map((r, i) => ({ jsonrpc: "2.0", id: ids[i], method: r.method, params: r.params })),
  );

  await limiter().acquire();
  stats.requests++;
  stats.calls += requests.length;

  let res: Response;
  try {
    res = await fetch(rpcUrl(), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: requests.length === 1 ? body.slice(1, -1) : body,
      signal: AbortSignal.timeout(requestTimeoutMs()),
    });
  } catch (err) {
    limiter().release();
    const timedOut = (err as Error).name === "TimeoutError" || (err as Error).name === "AbortError";
    if (attempt < 3) {
      await sleep(800 * (attempt + 1));
      return send<T>(requests, attempt + 1);
    }
    throw new RpcError(
      timedOut
        ? `RPC не ответил за ${Math.round(requestTimeoutMs() / 1000)} с`
        : `RPC недоступен: ${(err as Error).message}`,
    );
  }

  if (res.status === 429 || res.status === 503) {
    limiter().release();
    if (attempt >= 8) throw new RpcError("RPC держит лимит слишком долго", true);
    await sleep(limiter().trouble(attempt));
    return send<T>(requests, attempt + 1);
  }
  if (!res.ok) {
    limiter().release();
    const text = (await res.text()).slice(0, 300);

    // Провайдеры ограничивают размер пачки и прямо называют предел в
    // тексте отказа. Запоминаем его, режем запрос на части и повторяем:
    // иначе вся пачка засчитывается как пропущенная, а это молча
    // потерянные транзакции, а не замедление.
    const cap = /exceeds limit of (\d+)/i.exec(text);
    if (cap && requests.length > 1) {
      const limit = Math.max(1, Number(cap[1]));
      globalThis.__sttRpcBatchCap = Math.min(globalThis.__sttRpcBatchCap ?? limit, limit);

      const parts: (T | RpcError)[] = [];
      for (let i = 0; i < requests.length; i += limit) {
        parts.push(...(await send<T>(requests.slice(i, i + limit), attempt)));
      }
      return parts;
    }

    throw new RpcError(`HTTP ${res.status}: ${text}`);
  }

  let parsed: RpcReply<T> | RpcReply<T>[];
  try {
    parsed = (await res.json()) as RpcReply<T> | RpcReply<T>[];
  } finally {
    limiter().release();
  }

  const replies = Array.isArray(parsed) ? parsed : [parsed];
  const byId = new Map(replies.map((r) => [r.id, r]));

  // Провайдер мог вернуть лимит внутри тела, а не статусом.
  const limited = replies.some(
    (r) => r.error && (r.error.code === 429 || /rate|limit|too many/i.test(r.error.message)),
  );
  if (limited) {
    if (attempt >= 8) throw new RpcError("RPC держит лимит слишком долго", true);
    await sleep(limiter().trouble(attempt));
    return send<T>(requests, attempt + 1);
  }

  limiter().ok();

  return ids.map((id) => {
    const reply = byId.get(id);
    if (!reply) return new RpcError("RPC не вернул ответ на запрос");
    if (reply.error) return new RpcError(`RPC error ${reply.error.code}: ${reply.error.message}`);
    return reply.result as T;
  });
}

/** Одиночный вызов: ошибка поднимается исключением, как раньше. */
export async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const [one] = await send<T>([{ method, params }]);
  if (one instanceof RpcError) throw one;
  return one as T;
}

export interface SignatureInfo {
  signature: string;
  slot: number;
  blockTime: number | null;
  err: unknown;
}

/**
 * Все подписи адреса постранично, от новых к старым.
 * `limit` — потолок на адрес: без него один горячий адрес съест весь обход.
 */
export async function signaturesFor(
  address: string,
  opts: {
    limit: number;
    until?: number;
    since?: number;
    /**
     * Вызывается после каждой страницы. Сбор подписей — единственный шаг
     * без своих отметок прогресса, и на горячем адресе он идёт минутами:
     * без этого экран показывает нули и выглядит зависшим.
     */
    onPage?: (collected: number) => void;
  },
): Promise<SignatureInfo[]> {
  const out: SignatureInfo[] = [];
  let before: string | undefined;
  let pages = 0;

  while (out.length < opts.limit && pages < MAX_SIGNATURE_PAGES) {
    pages++;
    const page = Math.min(1000, opts.limit - out.length);
    const params: [string, Record<string, unknown>] = [address, { limit: page }];
    if (before !== undefined) params[1]["before"] = before;

    const batch = await rpc<SignatureInfo[] | null>("getSignaturesForAddress", params);

    // Пустая страница — вот единственный честный признак конца истории.
    //
    // Короткая страница таким признаком НЕ является: провайдеры режут
    // размер выдачи по тарифу и отдают, например, по 10 записей на
    // запрос, продолжая нормально листать через before. Остановка по
    // «пришло меньше, чем просили» обрывала обход на первой странице, и
    // снаружи это выглядело как адрес без истории.
    if (!batch || batch.length === 0) break;

    for (const s of batch) {
      if (s.err !== null && s.err !== undefined) continue;
      const t = s.blockTime ?? 0;
      if (opts.since !== undefined && t !== 0 && t < opts.since) return out;
      if (opts.until !== undefined && t !== 0 && t > opts.until) continue;
      out.push(s);
    }

    opts.onPage?.(out.length);

    // Курсор не сдвинулся — провайдер повторяет ту же страницу.
    // Без этой проверки цикл крутился бы до потолка страниц впустую.
    const last = batch.at(-1);
    if (!last || last.signature === before) break;
    before = last.signature;
  }
  return out;
}

export interface ParsedTx {
  slot: number;
  blockTime: number | null;
  meta: {
    err: unknown;
    fee: number;
    preBalances: number[];
    postBalances: number[];
    innerInstructions?: { index: number; instructions: ParsedIx[] }[];
  } | null;
  transaction: {
    message: {
      accountKeys: { pubkey: string; signer: boolean; writable: boolean }[];
      instructions: ParsedIx[];
    };
  };
}

export interface ParsedIx {
  program?: string;
  programId?: string;
  parsed?: { type?: string; info?: Record<string, unknown> };
  accounts?: string[];
}

/**
 * Разные узлы по-разному трактуют maxSupportedTransactionVersion: часть
 * отвечает -32015 и прямо называет в тексте версию, которую ожидает
 * увидеть. Поднимаем параметр по требованию узла, а не зашиваем число:
 * завтра появится следующая версия.
 */
let maxTxVersion = 0;

const VERSION_RE = /-32015|not supported by the requesting client/i;

const txParams = (signature: string): unknown[] => [
  signature,
  { maxSupportedTransactionVersion: maxTxVersion, encoding: "jsonParsed" },
];

/**
 * Пачка транзакций одним POST. На месте неудачной — null, чтобы обход
 * мог посчитать пропуск и идти дальше.
 */
export async function getTransactions(signatures: string[]): Promise<(ParsedTx | null)[]> {
  if (signatures.length === 0) return [];

  for (let attempt = 0; attempt < 3; attempt++) {
    const replies = await send<ParsedTx | null>(
      signatures.map((s) => ({ method: "getTransaction", params: txParams(s) })),
    );

    const versionComplaint = replies.find(
      (r): r is RpcError => r instanceof RpcError && VERSION_RE.test(r.message),
    );
    if (versionComplaint) {
      const asked = /maxSupportedTransactionVersion"?\s*:?\s*(\d+)/i.exec(versionComplaint.message);
      const next = asked ? Number(asked[1]) : maxTxVersion + 1;
      if (next > maxTxVersion) {
        maxTxVersion = next;
        continue; // вся пачка переспрашивается с новым параметром
      }
    }

    return replies.map((r) => (r instanceof RpcError ? null : r));
  }
  return signatures.map(() => null);
}

export const getTransaction = async (signature: string): Promise<ParsedTx | null> =>
  (await getTransactions([signature]))[0] ?? null;

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

export interface Holding {
  mint: string;
  amount: string;
  decimals: number;
}

export interface WalletBalance {
  address: string;
  lamports: bigint;
  holdings: Holding[];
}

interface TokenAccounts {
  value: {
    account: {
      data: {
        parsed?: {
          info?: {
            mint?: string;
            tokenAmount?: { amount?: string; decimals?: number; uiAmount?: number | null };
          };
        };
      };
    };
  }[];
}

/**
 * Что лежит на адресах прямо сейчас: SOL и остатки токенов.
 *
 * Три вызова на адрес — баланс и по одному на каждую из двух версий
 * Token Program. Поэтому это отдельное действие по кнопке, а не часть
 * обхода: при сотне узлов это три сотни запросов, и платить их каждый
 * раз незачем — баланс нужен точечно, когда уже понятно, кто интересен.
 *
 * Нулевые остатки отбрасываются: пустой токен-аккаунт остаётся после
 * продажи и о владении ничего не говорит.
 */
/**
 * Только остаток SOL, без списка токенов.
 *
 * getTokenAccountsByOwner на кошельке биржи отдаёт тысячи аккаунтов в
 * jsonParsed — это мегабайты на адрес, запрос упирается в таймаут и
 * уходит в повтор. Там, где нужен один остаток (проверка вотчлиста),
 * токены спрашивать незачем: один вызов вместо трёх и никакого риска.
 */
export async function fetchLamports(addresses: string[]): Promise<Map<string, bigint>> {
  const out = new Map<string, bigint>();
  if (addresses.length === 0) return out;

  const requests = addresses.map((a) => ({ method: "getBalance", params: [a] }));
  const replies: unknown[] = [];
  for (let i = 0; i < requests.length; i += batchSize()) {
    replies.push(...(await send<unknown>(requests.slice(i, i + batchSize()))));
  }

  addresses.forEach((address, i) => {
    const r = replies[i] as { value?: number } | RpcError | undefined;
    out.set(address, r instanceof RpcError || !r ? 0n : BigInt(r.value ?? 0));
  });
  return out;
}

export async function fetchBalances(addresses: string[]): Promise<WalletBalance[]> {
  if (addresses.length === 0) return [];

  const requests = addresses.flatMap((a) => [
    { method: "getBalance", params: [a] },
    { method: "getTokenAccountsByOwner", params: [a, { programId: TOKEN_PROGRAM }, { encoding: "jsonParsed" }] },
    { method: "getTokenAccountsByOwner", params: [a, { programId: TOKEN_2022 }, { encoding: "jsonParsed" }] },
  ]);

  const out: WalletBalance[] = [];
  const perCall = 3;
  const chunk = Math.max(perCall, batchSize() - (batchSize() % perCall));

  const replies: unknown[] = [];
  for (let i = 0; i < requests.length; i += chunk) {
    replies.push(...(await send<unknown>(requests.slice(i, i + chunk))));
  }

  addresses.forEach((address, i) => {
    const balance = replies[i * 3] as { value?: number } | RpcError | undefined;
    const classic = replies[i * 3 + 1] as TokenAccounts | RpcError | undefined;
    const t2022 = replies[i * 3 + 2] as TokenAccounts | RpcError | undefined;

    const holdings: Holding[] = [];
    for (const set of [classic, t2022]) {
      if (!set || set instanceof RpcError) continue;
      for (const acc of set.value ?? []) {
        const info = acc.account?.data?.parsed?.info;
        const amount = info?.tokenAmount?.amount;
        if (!info?.mint || amount === undefined || amount === "0") continue;
        holdings.push({
          mint: info.mint,
          amount,
          decimals: info.tokenAmount?.decimals ?? 0,
        });
      }
    }

    out.push({
      address,
      lamports: balance instanceof RpcError || !balance ? 0n : BigInt(balance.value ?? 0),
      holdings: holdings.slice(0, 50),
    });
  });

  return out;
}
