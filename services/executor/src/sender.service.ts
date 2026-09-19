import { Inject, Injectable, Logger } from "@nestjs/common";
import { config } from "@stt/config";
import type { RpcProvider } from "@stt/providers";
import { RPC } from "./tokens.js";

export interface SendResult { signature: string; via: "jito" | "rpc" | "sender-rpc" }

/**
 * Отправка транзакции (раздел 8, шаг 4).
 *
 * Идея ТЗ: Jito bundle с адаптивным tip и параллельный дубль через
 * staked RPC — кто первый, тот и прошёл, вторая упадёт по дублю блокхэша.
 * Здесь это реализовано как гонка Promise.any по всем настроенным
 * каналам. Оба платных канала опциональны: без них остаётся обычный RPC,
 * и бот работает, просто проигрывает гонку за первые слоты.
 */
@Injectable()
export class SenderService {
  private readonly log = new Logger(SenderService.name);
  private readonly cfg = config().execution;

  constructor(@Inject(RPC) private readonly rpc: RpcProvider) {}

  get hasFastPath(): boolean {
    return Boolean(this.cfg.jitoBlockEngineUrl || this.cfg.senderRpcUrl);
  }

  async send(signedBase64: string): Promise<SendResult> {
    const attempts: Promise<SendResult>[] = [
      this.rpc.sendRawTransaction(signedBase64).then((signature) => ({ signature, via: "rpc" as const })),
    ];

    if (this.cfg.senderRpcUrl) attempts.push(this.viaSenderRpc(signedBase64));
    if (this.cfg.jitoBlockEngineUrl) attempts.push(this.viaJito(signedBase64));

    try {
      return await Promise.any(attempts);
    } catch (err) {
      throw new Error(`все каналы отправки отказали: ${String(err)}`);
    }
  }

  private async viaSenderRpc(signedBase64: string): Promise<SendResult> {
    const res = await fetch(this.cfg.senderRpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "sendTransaction",
        params: [signedBase64, { encoding: "base64", skipPreflight: true, maxRetries: 0 }],
      }),
      signal: AbortSignal.timeout(3000),
    });
    const body = (await res.json()) as { result?: string; error?: { message: string } };
    if (!body.result) throw new Error(body.error?.message ?? "sender rpc отказал");
    return { signature: body.result, via: "sender-rpc" };
  }

  private async viaJito(signedBase64: string): Promise<SendResult> {
    // Jito bundle без tip бессмыслен (раздел 11 ТЗ): без чаевых бандл
    // просто не будет включён, и канал только съест время.
    if (this.cfg.jitoTipLamports <= 0n) throw new Error("jito без tip отключён");
    const res = await fetch(`${this.cfg.jitoBlockEngineUrl}/api/v1/bundles`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sendBundle", params: [[signedBase64]] }),
      signal: AbortSignal.timeout(3000),
    });
    const body = (await res.json()) as { result?: string; error?: { message: string } };
    if (!body.result) throw new Error(body.error?.message ?? "jito отказал");
    return { signature: body.result, via: "jito" };
  }

  /** Раздел 8: ждём подтверждения с таймаутом. */
  async confirm(signature: string, timeoutMs = this.cfg.confirmTimeoutMs): Promise<"confirmed" | "failed" | "timeout"> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const status = await this.rpc.getSignatureStatus(signature);
      if (status === "confirmed") return "confirmed";
      if (status === "failed") return "failed";
      await new Promise((r) => setTimeout(r, 500));
    }
    this.log.warn(`подтверждение ${signature} не получено за ${timeoutMs} мс`);
    return "timeout";
  }
}
