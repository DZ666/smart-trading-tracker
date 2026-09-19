import { Injectable, Logger } from "@nestjs/common";
import { config } from "@stt/config";
import { SYSTEM_ADDRESSES, priceScaled } from "@stt/core";

export interface Quote {
  inAmount: bigint;
  outAmount: bigint;
  /** цена SOL за единицу токена, масштабированное целое */
  price: bigint;
  slippageBps: number;
  /** сырой ответ агрегатора — нужен для сборки транзакции */
  raw: unknown;
  source: "jupiter" | "unavailable";
}

/**
 * Котировка (раздел 8, шаг 3). Jupiter Quote API бесплатен и публичен,
 * поэтому он же используется и в paper-режиме: цены настоящие, а
 * исполнение симулируется. Это ровно то, чего требует раздел 9 —
 * «котировка запрашивается реально».
 *
 * Прямые инструкции pump.fun bonding curve (быстрее и дешевле, пока токен
 * не мигрировал) — платная по latency оптимизация, которая требует чтения
 * аккаунта кривой на каждый вход. Отдельный модуль, включается после того,
 * как paper-режим покажет, что стратегия в принципе работает.
 */
@Injectable()
export class QuoteService {
  private readonly log = new Logger(QuoteService.name);
  private readonly base = config().execution.jupiterQuoteUrl;

  async quoteBuy(mint: string, lamports: bigint, slippageBps: number): Promise<Quote | null> {
    return this.quote(SYSTEM_ADDRESSES.WSOL, mint, lamports, slippageBps, "buy");
  }

  async quoteSell(mint: string, tokenAmount: bigint, slippageBps: number): Promise<Quote | null> {
    return this.quote(mint, SYSTEM_ADDRESSES.WSOL, tokenAmount, slippageBps, "sell");
  }

  private async quote(
    inputMint: string, outputMint: string, amount: bigint, slippageBps: number,
    side: "buy" | "sell",
  ): Promise<Quote | null> {
    const url =
      `${this.base}/quote?inputMint=${inputMint}&outputMint=${outputMint}` +
      `&amount=${amount}&slippageBps=${slippageBps}&onlyDirectRoutes=false`;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (!res.ok) return null;
      const body = (await res.json()) as { inAmount: string; outAmount: string };
      const inAmount = BigInt(body.inAmount);
      const outAmount = BigInt(body.outAmount);
      if (outAmount === 0n) return null;
      return {
        inAmount,
        outAmount,
        price: side === "buy" ? priceScaled(inAmount, outAmount) : priceScaled(outAmount, inAmount),
        slippageBps,
        raw: body,
        source: "jupiter",
      };
    } catch (err) {
      this.log.warn(`котировка ${side} ${outputMint}: ${String(err)}`);
      return null;
    }
  }

  /** Сборка транзакции свопа: агрегатор отдаёт готовую, нам остаётся подписать. */
  async buildSwapTransaction(quote: Quote, userPublicKey: string, tipLamports: bigint): Promise<string | null> {
    try {
      const res = await fetch(`${this.base}/swap`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          quoteResponse: quote.raw,
          userPublicKey,
          wrapAndUnwrapSol: true,
          dynamicComputeUnitLimit: true,
          prioritizationFeeLamports: tipLamports > 0n ? Number(tipLamports) : "auto",
        }),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return null;
      const body = (await res.json()) as { swapTransaction?: string };
      return body.swapTransaction ?? null;
    } catch (err) {
      this.log.error(`сборка транзакции: ${String(err)}`);
      return null;
    }
  }
}
