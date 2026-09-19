import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { PROGRAM_IDS, lamportsToSol } from "@stt/core";
import { getPool, insertSignal, recentlyTraded } from "@stt/db";
import { decodeTransaction, parseMintAccount, type DecodedTx } from "@stt/decoders";
import { signalLatency, signalsTotal, streamLagSeconds, streamLagSlots } from "@stt/metrics";
import type { BlockTransaction, RpcProvider, TxStream } from "@stt/providers";
import { DEFAULT_JOB_OPTS, entryQueue, exitQueue, EXIT_PRIORITY } from "@stt/queue";
import { ActiveListService } from "./active-list.service.js";
import { DedupService } from "./dedup.service.js";
import { DEFAULT_FILTERS, filterSignal, jobPriority, type SignalContext } from "./filters.js";
import { RPC, STREAM } from "./tokens.js";

/** Сколько ждём после launch, чтобы увидеть весь бандл (раздел 7). */
const BUNDLE_WAIT_MS = 900;

/**
 * Сервис 4 (раздел 7 ТЗ). Бюджет задержки от транзакции кластера
 * до постановки задачи в очередь — 300 мс.
 *
 * Здесь ловятся два разных события, и это главное отличие от обычного
 * копитрейда: не только покупка чужого токена, но и САМ ФАКТ создания
 * токена участником отслеживаемого кластера.
 */
@Injectable()
export class TrackerService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(TrackerService.name);
  private readonly abort = new AbortController();
  private entry = entryQueue();
  private exit = exitQueue();
  private running = false;
  private restartRequested = false;

  constructor(
    @Inject(STREAM) private readonly stream: TxStream,
    @Inject(RPC) private readonly rpc: RpcProvider,
    private readonly activeList: ActiveListService,
    private readonly dedup: DedupService,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.stream.isPaid) {
      this.log.warn(
        "стрим бесплатный (polling): задержка сотни миллисекунд, бюджет 300 мс не выполняется. " +
          "Для live нужен STREAM_PROVIDER=yellowstone.",
      );
    }
    this.activeList.onChange((addresses) => void this.onListChanged(addresses));
    this.running = true;
    void this.consume();
  }

  async onApplicationShutdown(): Promise<void> {
    this.running = false;
    this.abort.abort();
    await this.stream.close();
    await this.entry.close();
    await this.exit.close();
  }

  private async onListChanged(addresses: string[]): Promise<void> {
    try {
      await this.stream.updateFilter({ accountInclude: addresses });
      this.log.log(`фильтр стрима обновлён без разрыва: ${addresses.length} адресов`);
    } catch {
      // Провайдер не умеет обновлять фильтр на лету — переподключаемся.
      // Overlap обеспечивается тем, что подписка поднимается до закрытия
      // старой итерации: несколько дублей лучше пропущенной сделки.
      this.restartRequested = true;
      this.log.warn("провайдер не умеет обновлять фильтр — переподключение");
    }
  }

  private async consume(): Promise<void> {
    while (this.running) {
      this.restartRequested = false;
      const addresses = this.activeList.addresses();
      if (addresses.length === 0) {
        this.log.warn("активных кластеров нет — ждём скоринг");
        await sleep(10_000);
        continue;
      }
      try {
        for await (const tx of this.stream.subscribe({ accountInclude: addresses }, this.abort.signal)) {
          await this.onTransaction(tx);
          if (this.restartRequested) break;
        }
      } catch (err) {
        if (!this.running) return;
        this.log.error(`стрим упал: ${String(err)}`);
        await sleep(1000);
      }
    }
  }

  private async onTransaction(tx: BlockTransaction): Promise<void> {
    streamLagSlots.set({ service: "tracker" }, this.stream.lagSlots());
    streamLagSeconds.set({ service: "tracker" }, this.stream.lagSlots() * 0.4);

    const startedAt = Date.now();
    let decoded: DecodedTx;
    try {
      decoded = decodeTransaction(tx);
    } catch (err) {
      this.log.error(`ошибка парсера ${tx.signature}: ${String(err)}`);
      return;
    }

    // Горячий путь выхода идёт первым: продажа кластера обгоняет всё.
    await this.checkHotExit(decoded);

    for (const create of decoded.creates) {
      const cluster = this.activeList.clusterOf(create.creator);
      if (cluster) void this.handleLaunch(decoded, create.mint, cluster.clusterId, startedAt);
    }

    for (const swap of decoded.swaps) {
      if (swap.side !== "buy") continue;
      const cluster = this.activeList.clusterOf(swap.wallet);
      if (!cluster) continue;
      const isOwnLaunch = decoded.creates.some((c) => c.mint === swap.mint);
      if (isOwnLaunch) continue; // уже обработано как launch
      await this.handleEntry(decoded, swap.mint, swap.wallet, cluster.clusterId, startedAt);
    }
  }

  /**
   * Раздел 8 ТЗ, правила выхода с высшим приоритетом:
   *  - любая продажа кластера;
   *  - трансфер токена с адреса кластера на новый адрес — обычно это
   *    подготовка к сливу через свежий кошелёк.
   * Оба случая обгоняют все остальные проверки.
   */
  private async checkHotExit(tx: DecodedTx): Promise<void> {
    const triggers: { mint: string; trigger: "cluster_sell" | "cluster_transfer" }[] = [];

    for (const swap of tx.swaps) {
      if (swap.side === "sell" && this.activeList.clusterOf(swap.wallet)) {
        triggers.push({ mint: swap.mint, trigger: "cluster_sell" });
      }
    }
    for (const t of tx.transfers) {
      if (t.mint !== "native" && this.activeList.clusterOf(t.src) && !this.activeList.clusterOf(t.dst)) {
        triggers.push({ mint: t.mint, trigger: "cluster_transfer" });
      }
    }
    if (triggers.length === 0) return;

    const mints = [...new Set(triggers.map((t) => t.mint))];
    const { rows } = await getPool().query<{ id: string; mint: string }>(
      `SELECT id, mint FROM position WHERE state IN ('open','closing') AND mint = ANY($1)`,
      [mints],
    );
    for (const row of rows) {
      const trigger = triggers.find((t) => t.mint === row.mint)?.trigger ?? "cluster_sell";
      await this.exit.add(
        "exit",
        {
          positionId: Number(row.id),
          mint: row.mint,
          trigger,
          fraction: 1,
          detectedAtMs: Date.now(),
        },
        { ...DEFAULT_JOB_OPTS, priority: EXIT_PRIORITY[trigger], lifo: true },
      );
      this.log.warn(`горячий выход: ${trigger} по ${row.mint}, позиция ${row.id}`);
    }
  }

  private async handleLaunch(tx: DecodedTx, mint: string, clusterId: string, startedAt: number): Promise<void> {
    // Раздел 7: для launch дополнительно ждём 1–2 слота и считаем,
    // сколько кошельков кластера зашло в бандле и какую долю supply забрали.
    await sleep(BUNDLE_WAIT_MS);
    const bundle = await this.bundleShare(mint, clusterId);
    await this.emit({
      tx, mint, clusterId, kind: "launch", wallet: tx.creates[0]?.creator ?? "", startedAt,
      ctx: {
        kind: "launch",
        bundleSupplyPct: bundle.supplyPct,
        tickerReplayed: await this.tickerReplayed(clusterId, mint),
        mintAuthorityRevoked: null, // pump.fun отзывает по конструкции
        freezeAuthorityRevoked: null,
        hasRecentPosition: await recentlyTraded(mint, 24),
      },
      bundleSupplyPct: bundle.supplyPct,
    });
  }

  private async handleEntry(
    tx: DecodedTx, mint: string, wallet: string, clusterId: string, startedAt: number,
  ): Promise<void> {
    const info = await this.tokenInfo(mint);
    await this.emit({
      tx, mint, clusterId, kind: "entry", wallet, startedAt,
      ctx: {
        kind: "entry",
        tokenAgeSec: info.ageSec,
        poolLiquiditySol: info.liquiditySol,
        mintAuthorityRevoked: info.mintAuthorityRevoked,
        freezeAuthorityRevoked: info.freezeAuthorityRevoked,
        hasRecentPosition: await recentlyTraded(mint, 24),
        tickerReplayed: false,
      },
      bundleSupplyPct: null,
    });
  }

  private async emit(args: {
    tx: DecodedTx; mint: string; clusterId: string; kind: "launch" | "entry";
    wallet: string; startedAt: number; ctx: SignalContext; bundleSupplyPct: number | null;
  }): Promise<void> {
    const { tx, mint, clusterId, kind, wallet, startedAt, ctx } = args;

    const walletsInWindow = await this.dedup.countWallet(clusterId, mint, wallet);
    const clustersInMint = await this.dedup.countCluster(mint, clusterId);
    const first = await this.dedup.claim(clusterId, mint);
    if (!first) return; // восемь кошельков — один сигнал

    const reason = filterSignal(ctx, DEFAULT_FILTERS);
    const cluster = this.activeList.clusterOf(wallet) ?? { clusterId, rank: 999, medianDevExitMultiple: 0, medianTimeToPeakSec: 0, bundleSupplyPct: 0, wallets: [] };
    const latencyMs = Date.now() - startedAt;

    // Раздел 7: отфильтрованные сигналы пишем тоже, с причиной.
    const signalId = await insertSignal({
      clusterId, mint, kind,
      sourceSignature: tx.signature,
      sourceSlot: tx.slot,
      latencyMs,
      acted: reason === null,
      rejectReason: reason,
      walletsInWindow,
      clustersInMint,
      bundleSupplyPct: args.bundleSupplyPct,
    });

    signalLatency.observe({ kind }, latencyMs);
    signalsTotal.inc({ kind, acted: String(reason === null), reason: reason ? shortReason(reason) : "ok" });

    if (reason !== null) {
      this.log.log(`сигнал отфильтрован [${kind}] ${mint}: ${reason}`);
      return;
    }

    await this.entry.add(
      "entry",
      {
        signalId,
        clusterId,
        clusterRank: cluster.rank,
        mint,
        kind,
        detectedAtMs: tx.blockTime?.getTime() ?? startedAt,
        bundleSupplyPct: args.bundleSupplyPct,
        medianDevExitMultiple: cluster.medianDevExitMultiple,
        medianTimeToPeakSec: cluster.medianTimeToPeakSec,
      },
      { ...DEFAULT_JOB_OPTS, priority: jobPriority(kind, cluster.rank) },
    );
    this.log.log(`сигнал [${kind}] ${mint} кластер ${clusterId} (${latencyMs} мс, кошельков ${walletsInWindow})`);
  }

  private async bundleShare(mint: string, clusterId: string): Promise<{ wallets: number; supplyPct: number }> {
    const { rows } = await getPool().query<{ wallets: string; pct: string }>(
      `SELECT COUNT(DISTINCT t.wallet)::text AS wallets,
              COALESCE(SUM(t.token_amount) / NULLIF((SELECT SUM(token_amount) FROM trade
                        WHERE mint = $1 AND side = 'buy'), 0), 0)::text AS pct
         FROM trade t
         JOIN cluster_member m ON m.wallet = t.wallet AND m.cluster_id = $2
        WHERE t.mint = $1 AND t.side = 'buy'`,
      [mint, clusterId],
    );
    return { wallets: Number(rows[0]?.wallets ?? 0), supplyPct: Number(rows[0]?.pct ?? 0) };
  }

  private async tickerReplayed(clusterId: string, mint: string): Promise<boolean> {
    const { rows } = await getPool().query<{ n: string }>(
      `SELECT COUNT(*)::text AS n
         FROM token prev
         JOIN cluster_member m ON m.wallet = prev.creator AND m.cluster_id = $1
        WHERE prev.mint <> $2
          AND prev.symbol IS NOT NULL
          AND prev.symbol = (SELECT symbol FROM token WHERE mint = $2)`,
      [clusterId, mint],
    );
    return Number(rows[0]?.n ?? 0) > 0;
  }

  private async tokenInfo(mint: string): Promise<{
    ageSec: number; liquiditySol: number;
    mintAuthorityRevoked: boolean | null; freezeAuthorityRevoked: boolean | null;
  }> {
    const { rows } = await getPool().query<{ created_at: Date | null; launchpad: string | null; vol: string }>(
      `SELECT t.created_at, t.launchpad,
              COALESCE((SELECT SUM(sol_amount) FROM trade
                         WHERE mint = $1 AND block_time > now() - interval '5 minutes'), 0)::text AS vol
         FROM token t WHERE t.mint = $1`,
      [mint],
    );
    const row = rows[0];
    const ageSec = row?.created_at ? (Date.now() - row.created_at.getTime()) / 1000 : Number.POSITIVE_INFINITY;

    // Оценка ликвидности: объём торгов за 5 минут. Точная глубина пула
    // требует чтения аккаунта пула каждой площадки — это добавит десятки
    // миллисекунд в горячий путь, а для фильтра «не пустой ли пул» хватает
    // объёма. Бэктест считает проскальзывание по фактической глубине.
    const liquiditySol = lamportsToSol(BigInt(String(row?.vol ?? "0").split(".")[0] ?? "0"));

    // Для не-pump.fun токенов проверяем authority на цепочке.
    let mintAuthorityRevoked: boolean | null = null;
    let freezeAuthorityRevoked: boolean | null = null;
    if (row?.launchpad && row.launchpad !== "pumpfun") {
      try {
        const data = await this.rpc.getAccountInfoBase64(mint);
        const parsed = data ? parseMintAccount(data) : null;
        mintAuthorityRevoked = parsed?.mintAuthorityRevoked ?? null;
        freezeAuthorityRevoked = parsed?.freezeAuthorityRevoked ?? null;
      } catch {
        // Не смогли проверить — не пускаем: неизвестность здесь дороже
        // пропущенного сигнала.
        mintAuthorityRevoked = false;
      }
    }
    return { ageSec, liquiditySol, mintAuthorityRevoked, freezeAuthorityRevoked };
  }
}

function shortReason(reason: string): string {
  return reason.split(" ").slice(0, 2).join("_").replace(/[^\wа-яА-Я_]/g, "");
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

void PROGRAM_IDS;
