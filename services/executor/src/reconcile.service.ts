import { Inject, Injectable, Logger } from "@nestjs/common";
import { Alerts } from "@stt/alerts";
import { config } from "@stt/config";
import { openPositions } from "@stt/db";
import type { RpcProvider } from "@stt/providers";
import { ALERTS, RPC } from "./tokens.js";
import { RiskService } from "./risk.service.js";
import { TradeExecutorService } from "./trade-executor.service.js";

/**
 * Раздел 8 ТЗ: сверка состояния при старте. Читаем реальные балансы
 * токенов кошелька и сопоставляем с position. Расхождение — алерт,
 * автоторговля не стартует.
 *
 * Это защита от самого дорогого класса ошибок: бот думает, что позиция
 * закрыта, а токены на кошельке лежат, или наоборот — думает, что держит,
 * а продавать нечего, и все правила выхода работают вхолостую.
 */
@Injectable()
export class ReconcileService {
  private readonly log = new Logger(ReconcileService.name);
  private readonly cfg = config();

  constructor(
    @Inject(RPC) private readonly rpc: RpcProvider,
    @Inject(ALERTS) private readonly alerts: Alerts,
    private readonly executor: TradeExecutorService,
    private readonly risk: RiskService,
  ) {}

  async run(): Promise<boolean> {
    const pubkey = this.executor.publicKey;
    if (this.cfg.mode !== "live" || !pubkey) {
      this.log.log(`режим ${this.cfg.mode}: сверка балансов не требуется`);
      return true;
    }

    const positions = await openPositions();
    let onchain: { mint: string; amount: bigint }[];
    try {
      onchain = await this.rpc.getTokenBalances(pubkey);
    } catch (err) {
      await this.alerts.notify("critical", "Сверка не выполнена", [String(err)]);
      await this.risk.autoKill.onBalanceMismatch();
      return false;
    }

    const byMint = new Map(onchain.map((t) => [t.mint, t.amount]));
    const problems: string[] = [];

    for (const p of positions) {
      const actual = byMint.get(p.mint) ?? 0n;
      // Допуск 1%: округления ATA и комиссии токена — это не расхождение.
      const diff = actual > p.tokenAmount ? actual - p.tokenAmount : p.tokenAmount - actual;
      if (p.tokenAmount > 0n && (diff * 100n) / p.tokenAmount > 1n) {
        problems.push(`${p.mint}: в БД ${p.tokenAmount}, на кошельке ${actual}`);
      }
      byMint.delete(p.mint);
    }
    for (const [mint, amount] of byMint) {
      if (amount > 0n) problems.push(`${mint}: ${amount} на кошельке без позиции в БД`);
    }

    if (problems.length === 0) {
      this.log.log(`сверка пройдена: ${positions.length} позиций совпадают с кошельком`);
      return true;
    }

    await this.alerts.notify("critical", "Расхождение баланса с БД", [
      ...problems.slice(0, 10),
      problems.length > 10 ? `...и ещё ${problems.length - 10}` : "",
      "автоторговля не стартует",
    ].filter(Boolean));
    await this.risk.autoKill.onBalanceMismatch();
    return false;
  }
}
