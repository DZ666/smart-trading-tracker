import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { config } from "@stt/config";
import { formatSol, priceScaled, type TradingMode } from "@stt/core";
import { decodeTransaction } from "@stt/decoders";
import { executionsTotal, slippageBps as slippageMetric } from "@stt/metrics";
import type { RpcProvider } from "@stt/providers";
import { signSerializedTransaction, transactionSignature, type Keypair } from "@stt/wallet";
import { QuoteService } from "./quote.service.js";
import { SenderService } from "./sender.service.js";
import { KEYPAIR, RPC } from "./tokens.js";

export interface FillResult {
  status: "confirmed" | "failed" | "skipped";
  signature: string | null;
  /** сколько SOL реально потрачено (buy) или получено (sell) */
  solAmount: bigint;
  tokenAmount: bigint;
  price: bigint;
  slippageBps: number | null;
  feeSol: bigint;
  error: string | null;
}

const SKIPPED: FillResult = {
  status: "skipped", signature: null, solAmount: 0n, tokenAmount: 0n,
  price: 0n, slippageBps: null, feeSol: 0n, error: null,
};

/**
 * Единственный компонент, имеющий доступ к приватному ключу (раздел 8 ТЗ).
 *
 * Три режима раздела 9 реализованы здесь и только здесь, чтобы остальной
 * код не знал, торгуем мы на самом деле или нет:
 *   dry-run — сигналы пишутся, транзакции не собираются;
 *   paper   — котировка запрашивается реально, исполнение симулируется
 *             с пессимистичным проскальзыванием;
 *   live    — реальные сделки.
 */
@Injectable()
export class TradeExecutorService {
  private readonly log = new Logger(TradeExecutorService.name);
  private readonly cfg = config();
  readonly mode: TradingMode = this.cfg.mode;

  constructor(
    private readonly quotes: QuoteService,
    private readonly sender: SenderService,
    @Inject(RPC) private readonly rpc: RpcProvider,
    @Optional() @Inject(KEYPAIR) private readonly keypair: Keypair | null,
  ) {}

  get publicKey(): string | null {
    return this.keypair?.publicKey ?? null;
  }

  /**
   * taker передаём только в live: в paper транзакция не нужна,
   * а лишний taker заставил бы Jupiter собирать её впустую.
   */
  private takerForMode(): string | null {
    return this.mode === "live" ? this.keypair?.publicKey ?? null : null;
  }

  async buy(mint: string, lamports: bigint, attempt: number): Promise<FillResult> {
    const slippage = this.cfg.execution.slippageBps * attempt;
    if (this.mode === "dry-run") {
      this.log.log(`[dry-run] покупка ${mint} на ${formatSol(lamports)} SOL — транзакция не собирается`);
      return SKIPPED;
    }

    const quote = await this.quotes.quoteBuy(mint, lamports, slippage, this.takerForMode());
    if (!quote) return { ...SKIPPED, status: "failed", error: "котировка недоступна" };

    if (this.mode === "paper") return this.simulate("buy", quote.inAmount, quote.outAmount, slippage);
    return this.executeLive("buy", quote, mint, slippage);
  }

  async sell(mint: string, tokenAmount: bigint, attempt: number): Promise<FillResult> {
    // Раздел 8: продажа ретраится агрессивнее покупки и эскалирует
    // проскальзывание по попыткам — не выйти хуже, чем не зайти.
    const slippage = Math.min(9900, this.cfg.execution.slippageBpsExit * attempt);
    if (this.mode === "dry-run") return SKIPPED;

    const quote = await this.quotes.quoteSell(mint, tokenAmount, slippage, this.takerForMode());
    if (!quote) return { ...SKIPPED, status: "failed", error: "котировка недоступна" };

    if (this.mode === "paper") return this.simulate("sell", quote.outAmount, quote.inAmount, slippage);
    return this.executeLive("sell", quote, mint, slippage);
  }

  /**
   * Paper: цены настоящие, исполнение — нет. Добавляем пессимистичное
   * проскальзывание и реалистичную долю провалов: если этого не делать,
   * paper покажет цифры, которых в live не будет (раздел 10).
   */
  private simulate(side: "buy" | "sell", solAmount: bigint, tokenAmount: bigint, slippage: number): FillResult {
    if (Math.random() < this.cfg.execution.paperFailureRate) {
      executionsTotal.inc({ kind: side, status: "failed" });
      return { ...SKIPPED, status: "failed", error: "симуляция: транзакция не прошла" };
    }
    const penalty = BigInt(this.cfg.execution.paperExtraSlippageBps);
    const worseTokens = side === "buy" ? (tokenAmount * (10_000n - penalty)) / 10_000n : tokenAmount;
    const worseSol = side === "sell" ? (solAmount * (10_000n - penalty)) / 10_000n : solAmount;
    const fee = 5_000n + this.cfg.execution.jitoTipLamports;

    executionsTotal.inc({ kind: side, status: "confirmed" });
    slippageMetric.observe({ kind: side }, this.cfg.execution.paperExtraSlippageBps);
    return {
      status: "confirmed",
      signature: `paper-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      solAmount: worseSol,
      tokenAmount: worseTokens,
      price: priceScaled(worseSol, worseTokens),
      slippageBps: slippage,
      feeSol: fee,
      error: null,
    };
  }

  private async executeLive(
    side: "buy" | "sell",
    quote: { transaction: string | null; outAmount: bigint },
    mint: string,
    slippage: number,
  ): Promise<FillResult> {
    if (!this.keypair) return { ...SKIPPED, status: "failed", error: "нет ключа кошелька" };
    if (!quote.transaction) {
      return { ...SKIPPED, status: "failed", error: "агрегатор не отдал транзакцию" };
    }

    const signed = signSerializedTransaction(quote.transaction, this.keypair);
    const localSignature = transactionSignature(signed);

    let sent;
    try {
      sent = await this.sender.send(signed);
    } catch (err) {
      executionsTotal.inc({ kind: side, status: "failed" });
      return { ...SKIPPED, status: "failed", signature: localSignature, error: String(err) };
    }

    const status = await this.sender.confirm(sent.signature);
    if (status !== "confirmed") {
      executionsTotal.inc({ kind: side, status: "failed" });
      return { ...SKIPPED, status: "failed", signature: sent.signature, error: `подтверждение: ${status}` };
    }

    // Раздел 8, шаг 5: по факту исполнения пишем РЕАЛЬНЫЕ суммы из
    // postTokenBalances, а не из котировки. Котировка — намерение,
    // а не результат, и разница между ними и есть проскальзывание.
    const actual = await this.readActualFill(sent.signature, mint, side);
    const expected = quote.outAmount;
    const got = side === "buy" ? actual.tokenAmount : actual.solAmount;
    const realSlippage = expected > 0n && got > 0n
      ? Number(((expected - got) * 10_000n) / expected)
      : null;
    if (realSlippage !== null) slippageMetric.observe({ kind: side }, Math.max(0, realSlippage));

    executionsTotal.inc({ kind: side, status: "confirmed" });
    return {
      status: "confirmed",
      signature: sent.signature,
      solAmount: actual.solAmount,
      tokenAmount: actual.tokenAmount,
      price: priceScaled(actual.solAmount, actual.tokenAmount),
      slippageBps: realSlippage ?? slippage,
      feeSol: actual.fee,
      error: null,
    };
  }

  private async readActualFill(
    signature: string, mint: string, side: "buy" | "sell",
  ): Promise<{ solAmount: bigint; tokenAmount: bigint; fee: bigint }> {
    try {
      const tx = await this.rpc.getTransaction(signature);
      if (!tx) return { solAmount: 0n, tokenAmount: 0n, fee: 0n };
      const decoded = decodeTransaction(tx);
      const swap = decoded.swaps.find((s) => s.mint === mint && s.wallet === this.keypair?.publicKey)
        ?? decoded.swaps.find((s) => s.mint === mint);
      if (!swap) return { solAmount: 0n, tokenAmount: 0n, fee: decoded.feeLamports };
      void side;
      return { solAmount: swap.solLamports, tokenAmount: swap.tokenAmount, fee: decoded.feeLamports };
    } catch (err) {
      this.log.error(`не удалось прочитать фактическое исполнение ${signature}: ${String(err)}`);
      return { solAmount: 0n, tokenAmount: 0n, fee: 0n };
    }
  }
}
