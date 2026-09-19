import { Injectable, Logger } from "@nestjs/common";
import { config } from "@stt/config";
import { SYSTEM_ADDRESSES, priceScaled } from "@stt/core";

export interface Quote {
  inAmount: bigint;
  outAmount: bigint;
  /** цена SOL за единицу токена, масштабированное целое */
  price: bigint;
  slippageBps: number;
  priceImpactPct: number;
  /** base64-транзакция; приходит только если передан taker */
  transaction: string | null;
  requestId: string | null;
  source: "jupiter";
}

interface OrderResponse {
  inAmount: string;
  outAmount: string;
  priceImpact?: string;
  transaction?: string | null;
  requestId?: string | null;
  errorCode?: string;
  errorMessage?: string;
}

/**
 * Котировка и сборка транзакции (раздел 8, шаг 3).
 *
 * Swap API v2: один запрос /order отдаёт и котировку, и уже собранную
 * base64-транзакцию, если передать taker. Это на один сетевой раунд
 * меньше, чем старая пара quote + swap, а в горячем пути каждый раунд
 * стоит десятки миллисекунд.
 *
 * Без ключа Jupiter разрешает 0.5 запроса в секунду — для ресёрча
 * хватает, для торговли нет. Ключ передаётся заголовком x-api-key.
 *
 * Прямые инструкции pump.fun bonding curve (быстрее и дешевле, пока
 * токен не мигрировал) — отдельная оптимизация: она требует чтения
 * аккаунта кривой на каждый вход и включается после того, как paper
 * покажет, что стратегия вообще работает.
 */
@Injectable()
export class QuoteService {
  private readonly log = new Logger(QuoteService.name);
  private readonly cfg = config().execution;

  private headers(): Record<string, string> {
    return this.cfg.jupiterApiKey ? { "x-api-key": this.cfg.jupiterApiKey } : {};
  }

  async quoteBuy(
    mint: string, lamports: bigint, slippageBps: number, taker: string | null,
  ): Promise<Quote | null> {
    return this.order(SYSTEM_ADDRESSES.WSOL, mint, lamports, slippageBps, taker, "buy");
  }

  async quoteSell(
    mint: string, tokenAmount: bigint, slippageBps: number, taker: string | null,
  ): Promise<Quote | null> {
    return this.order(mint, SYSTEM_ADDRESSES.WSOL, tokenAmount, slippageBps, taker, "sell");
  }

  private async order(
    inputMint: string, outputMint: string, amount: bigint, slippageBps: number,
    taker: string | null, side: "buy" | "sell",
  ): Promise<Quote | null> {
    const params = new URLSearchParams({
      inputMint,
      outputMint,
      amount: amount.toString(),
      slippageBps: String(slippageBps),
    });
    // Без taker ответ содержит только котировку — ровно то, что нужно
    // в paper-режиме: цены настоящие, транзакция не собирается.
    if (taker) params.set("taker", taker);
    if (this.cfg.jitoTipLamports > 0n) params.set("jitoTipLamports", String(this.cfg.jitoTipLamports));

    try {
      const res = await fetch(`${this.cfg.jupiterApiUrl}/swap/v2/order?${params.toString()}`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) {
        this.log.warn(`котировка ${side} ${outputMint}: HTTP ${res.status}`);
        return null;
      }
      const body = (await res.json()) as OrderResponse;
      if (body.errorCode) {
        this.log.warn(`котировка ${side} ${outputMint}: ${body.errorCode} ${body.errorMessage ?? ""}`);
        return null;
      }

      const inAmount = BigInt(body.inAmount);
      const outAmount = BigInt(body.outAmount);
      if (outAmount === 0n) return null;

      return {
        inAmount,
        outAmount,
        price: side === "buy" ? priceScaled(inAmount, outAmount) : priceScaled(outAmount, inAmount),
        slippageBps,
        priceImpactPct: Number(body.priceImpact ?? 0),
        transaction: body.transaction ?? null,
        requestId: body.requestId ?? null,
        source: "jupiter",
      };
    } catch (err) {
      this.log.warn(`котировка ${side} ${outputMint}: ${String(err)}`);
      return null;
    }
  }
}
