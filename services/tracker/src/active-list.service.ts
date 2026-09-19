import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { activeClusters, type ActiveCluster } from "@stt/db";

const RELOAD_MS = 60_000;

/**
 * Раздел 7 ТЗ: список адресов активных кластеров (обычно 500–3000).
 * Перезагружается при смене is_active. Подписка обновляется без разрыва
 * стрима, если провайдер это умеет; иначе переподключение с overlap,
 * чтобы не потерять сделки — этим занимается TrackerService.
 */
@Injectable()
export class ActiveListService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(ActiveListService.name);
  private walletToCluster = new Map<string, ActiveCluster>();
  private timer?: NodeJS.Timeout;
  private version = 0;
  private listeners: ((addresses: string[]) => void)[] = [];

  async onApplicationBootstrap(): Promise<void> {
    await this.reload();
    this.timer = setInterval(() => void this.reload(), RELOAD_MS);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  onChange(fn: (addresses: string[]) => void): void {
    this.listeners.push(fn);
  }

  clusterOf(wallet: string): ActiveCluster | undefined {
    return this.walletToCluster.get(wallet);
  }

  addresses(): string[] {
    return [...this.walletToCluster.keys()];
  }

  currentVersion(): number {
    return this.version;
  }

  async reload(): Promise<void> {
    try {
      const clusters = await activeClusters();
      const next = new Map<string, ActiveCluster>();
      for (const c of clusters) for (const w of c.wallets) next.set(w, c);

      const changed =
        next.size !== this.walletToCluster.size ||
        [...next.keys()].some((k) => !this.walletToCluster.has(k));

      this.walletToCluster = next;
      if (changed) {
        this.version++;
        this.log.log(`активный список: ${clusters.length} кластеров, ${next.size} адресов`);
        for (const fn of this.listeners) fn([...next.keys()]);
      }
    } catch (err) {
      // Офлайн-часть могла упасть — онлайн продолжает торговать по
      // последнему списку кластеров (раздел 2 ТЗ).
      this.log.error(`не удалось обновить активный список: ${String(err)}`);
    }
  }
}
