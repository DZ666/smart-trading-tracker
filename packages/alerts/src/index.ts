import { config } from "@stt/config";

/**
 * Раздел 12.3 ТЗ: Telegram — единственный интерфейс, доступный не из дома.
 * Алерты о входах и выходах, срабатывания лимитов, kill-switch,
 * сводка PnL раз в сутки и команды /stop, /close_all, /status.
 *
 * Без зависимостей: Bot API — это обычный HTTP, а лишняя библиотека
 * в процессе, который держит приватный ключ, не нужна.
 */
export interface TelegramCommands {
  stop(): Promise<string>;
  closeAll(): Promise<string>;
  status(): Promise<string>;
}

export class TelegramBot {
  private offset = 0;
  private polling = false;

  constructor(
    private readonly token: string,
    private readonly chatId: string,
    private readonly commands?: TelegramCommands,
  ) {}

  static fromConfig(commands?: TelegramCommands): TelegramBot | null {
    const c = config().alerts;
    if (!c.telegramToken || !c.telegramChatId) return null;
    return new TelegramBot(c.telegramToken, c.telegramChatId, commands);
  }

  async send(text: string): Promise<void> {
    try {
      await fetch(`https://api.telegram.org/bot${this.token}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: this.chatId, text, parse_mode: "HTML" }),
      });
    } catch (err) {
      // Алерт, который уронил торговый процесс, хуже неотправленного алерта.
      console.error("telegram send failed:", String(err));
    }
  }

  startPolling(signal?: AbortSignal): void {
    if (!this.commands || this.polling) return;
    this.polling = true;
    void this.loop(signal);
  }

  private async loop(signal?: AbortSignal): Promise<void> {
    while (!signal?.aborted) {
      try {
        const res = await fetch(
          `https://api.telegram.org/bot${this.token}/getUpdates?timeout=30&offset=${this.offset}`,
        );
        const body = (await res.json()) as { result?: TelegramUpdate[] };
        for (const update of body.result ?? []) {
          this.offset = update.update_id + 1;
          const text = update.message?.text?.trim() ?? "";
          if (String(update.message?.chat?.id) !== this.chatId) continue;
          await this.handle(text);
        }
      } catch {
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
    this.polling = false;
  }

  private async handle(text: string): Promise<void> {
    if (!this.commands) return;
    const cmd = text.split(/\s+/)[0]?.toLowerCase() ?? "";
    try {
      if (cmd === "/stop") await this.send(await this.commands.stop());
      else if (cmd === "/close_all") await this.send(await this.commands.closeAll());
      else if (cmd === "/status") await this.send(await this.commands.status());
      else if (cmd === "/start" || cmd === "/help")
        await this.send("Команды: /status — состояние, /stop — остановить покупки, /close_all — закрыть всё");
    } catch (err) {
      await this.send(`Ошибка команды ${cmd}: ${String(err)}`);
    }
  }
}

interface TelegramUpdate {
  update_id: number;
  message?: { text?: string; chat?: { id: number } };
}

export type AlertLevel = "info" | "warn" | "critical";

const PREFIX: Record<AlertLevel, string> = { info: "ℹ️", warn: "⚠️", critical: "🔴" };

export class Alerts {
  constructor(private readonly bot: TelegramBot | null) {}

  async notify(level: AlertLevel, title: string, lines: readonly string[] = []): Promise<void> {
    const text = [`${PREFIX[level]} <b>${title}</b>`, ...lines].join("\n");
    console.log(`[alert:${level}] ${title} ${lines.join(" | ")}`);
    await this.bot?.send(text);
  }
}
