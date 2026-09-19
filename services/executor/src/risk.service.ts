import { Inject, Injectable, Logger } from "@nestjs/common";
import { Alerts } from "@stt/alerts";
import { config } from "@stt/config";
import { formatSol, lamportsToSol, type Lamports } from "@stt/core";
import { dailyStats } from "@stt/db";
import { openPositionsGauge, pnlDailySol } from "@stt/metrics";
import { redis } from "@stt/queue";
import { AutoKillConditions, KillSwitch, RiskGuard, type AccountState, type RiskDecision } from "@stt/risk";
import type { RpcProvider } from "@stt/providers";
import { ALERTS, RPC } from "./tokens.js";
import { TradeExecutorService } from "./trade-executor.service.js";

/**
 * Риск-контур (раздел 9 ТЗ). Это не опциональная часть:
 * бот без лимитов теряет депозит за одну ночь при любом баге
 * в парсере или сигнале.
 */
@Injectable()
export class RiskService {
  private readonly log = new Logger(RiskService.name);
  private readonly cfg = config();
  private readonly guard = new RiskGuard(this.cfg.risk);
  readonly killSwitch: KillSwitch;
  readonly autoKill: AutoKillConditions;

  constructor(
    @Inject(RPC) private readonly rpc: RpcProvider,
    @Inject(ALERTS) private readonly alerts: Alerts,
    private readonly executor: TradeExecutorService,
  ) {
    this.killSwitch = new KillSwitch(
      this.cfg.alerts.killSwitchFile,
      redis(),
      (reason) => void this.alerts.notify("critical", "KILL-SWITCH", [`причина: ${reason}`]),
    );
    this.autoKill = new AutoKillConditions(this.killSwitch);
  }

  async accountState(): Promise<AccountState> {
    const stats = await dailyStats();
    const pubkey = this.executor.publicKey;
    let balance: Lamports = 0n;
    if (pubkey) {
      try {
        balance = await this.rpc.getBalance(pubkey);
      } catch (err) {
        this.log.warn(`не удалось прочитать баланс: ${String(err)}`);
      }
    }
    // В paper и dry-run реального кошелька может не быть: считаем банк
    // от лимита экспозиции, чтобы правила размера позиции работали так же.
    if (balance === 0n && this.cfg.mode !== "live") balance = this.cfg.risk.maxTotalExposure * 10n;

    openPositionsGauge.set(stats.openCount);
    pnlDailySol.set(lamportsToSol(stats.pnlToday));

    return {
      balance,
      bank: balance + stats.exposure,
      exposure: stats.exposure,
      openPositions: stats.openCount,
      tradesLastHour: stats.tradesLastHour,
      tradesToday: stats.tradesToday,
      pnlToday: stats.pnlToday,
    };
  }

  async checkBuy(requested: Lamports): Promise<RiskDecision> {
    if (await this.killSwitch.isActive()) {
      return { allowed: false, reason: "kill-switch активен", size: 0n };
    }
    const state = await this.accountState();
    const decision = this.guard.check(requested, state);
    if (!decision.allowed) {
      await this.alerts.notify("warn", "Лимит сработал", [decision.reason ?? ""]);
    }
    // Дневной лимит убытка останавливает ПОКУПКИ до конца суток,
    // выходы при этом продолжают работать (раздел 9).
    if (state.pnlToday <= -this.cfg.risk.dailyLossLimit) {
      await this.killSwitch.trip("daily_loss");
    }
    return decision;
  }

  async statusText(): Promise<string> {
    const s = await this.accountState();
    const kill = await this.killSwitch.isActive();
    return [
      `режим: ${this.cfg.mode}`,
      `kill-switch: ${kill ? `ДА (${this.killSwitch.state().reason ?? "manual"})` : "нет"}`,
      `баланс: ${formatSol(s.balance)} SOL, экспозиция ${formatSol(s.exposure)} SOL`,
      `позиций открыто: ${s.openPositions}/${this.cfg.risk.maxOpenPositions}`,
      `сделок: час ${s.tradesLastHour}, сутки ${s.tradesToday}`,
      `PnL за сутки: ${formatSol(s.pnlToday)} SOL`,
    ].join("\n");
  }
}
