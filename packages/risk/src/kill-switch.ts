import { existsSync, writeFileSync, unlinkSync } from "node:fs";
import type { Redis } from "ioredis";
import { killSwitchGauge } from "@stt/metrics";

export type KillReason =
  | "manual"
  | "consecutive_failures"
  | "stream_lag"
  | "balance_mismatch"
  | "parser_error"
  | "daily_loss";

export interface KillState { active: boolean; reason: KillReason | null; since: Date | null }

const REDIS_KEY = "stt:kill-switch";

/**
 * Раздел 9 ТЗ. Останавливает НОВЫЕ ПОКУПКИ мгновенно; выходы продолжают
 * работать — иначе бот застрянет в позициях ровно тогда, когда из них
 * надо выходить быстрее всего.
 *
 * Два независимых носителя состояния: файл-флаг на диске (переживает
 * рестарт и работает, когда Redis лёг) и ключ в Redis (виден всем
 * процессам сразу). Активен, если сработал любой.
 */
export class KillSwitch {
  private local: KillState = { active: false, reason: null, since: null };

  constructor(
    private readonly filePath: string,
    private readonly redis?: Redis,
    private readonly onTrip?: (reason: KillReason) => void | Promise<void>,
  ) {}

  async isActive(): Promise<boolean> {
    if (this.local.active) return true;
    if (existsSync(this.filePath)) return true;
    if (this.redis) {
      try {
        if (await this.redis.get(REDIS_KEY)) return true;
      } catch {
        // Redis недоступен — считаем, что не остановлены, файл-флаг остаётся.
      }
    }
    return false;
  }

  async trip(reason: KillReason): Promise<void> {
    if (this.local.active) return;
    this.local = { active: true, reason, since: new Date() };
    killSwitchGauge.set(1);
    try {
      writeFileSync(this.filePath, `${reason}\n${new Date().toISOString()}\n`, { mode: 0o600 });
    } catch (err) {
      console.error("kill-switch: не удалось записать файл-флаг", String(err));
    }
    try {
      await this.redis?.set(REDIS_KEY, reason);
    } catch { /* см. выше */ }
    await this.onTrip?.(reason);
  }

  async reset(): Promise<void> {
    this.local = { active: false, reason: null, since: null };
    killSwitchGauge.set(0);
    try { if (existsSync(this.filePath)) unlinkSync(this.filePath); } catch { /* ignore */ }
    try { await this.redis?.del(REDIS_KEY); } catch { /* ignore */ }
  }

  state(): KillState {
    return this.local;
  }
}

/**
 * Автоматические условия раздела 9: 5 неудачных исполнений подряд,
 * отставание стрима больше 10 секунд, расхождение баланса с БД,
 * ошибка парсера.
 */
export class AutoKillConditions {
  private consecutiveFailures = 0;

  constructor(
    private readonly kill: KillSwitch,
    private readonly opts: { maxConsecutiveFailures?: number; maxStreamLagSec?: number } = {},
  ) {}

  async onExecution(ok: boolean): Promise<void> {
    if (ok) {
      this.consecutiveFailures = 0;
      return;
    }
    this.consecutiveFailures++;
    if (this.consecutiveFailures >= (this.opts.maxConsecutiveFailures ?? 5)) {
      await this.kill.trip("consecutive_failures");
    }
  }

  async onStreamLag(seconds: number): Promise<void> {
    if (seconds > (this.opts.maxStreamLagSec ?? 10)) await this.kill.trip("stream_lag");
  }

  async onBalanceMismatch(): Promise<void> {
    await this.kill.trip("balance_mismatch");
  }

  async onParserError(): Promise<void> {
    await this.kill.trip("parser_error");
  }
}
