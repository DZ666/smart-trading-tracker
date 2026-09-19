import { Injectable } from "@nestjs/common";
import { redis } from "@stt/queue";

/**
 * Раздел 7 ТЗ. Восемь кошельков одного кластера дадут восемь транзакций —
 * сигнал должен быть один. Но обратная сторона важна не меньше: для
 * подтверждения силы сигнала считаем, сколько кошельков кластера зашло
 * за окно и сколько независимых кластеров зашло в этот mint.
 */
@Injectable()
export class DedupService {
  private readonly ttlSec = 3600;

  async claim(clusterId: string, mint: string): Promise<boolean> {
    const ok = await redis().set(`signal:${clusterId}:${mint}`, "1", "EX", this.ttlSec, "NX");
    return ok === "OK";
  }

  async countWallet(clusterId: string, mint: string, wallet: string): Promise<number> {
    const key = `signal:wallets:${clusterId}:${mint}`;
    const pipe = redis().pipeline();
    pipe.sadd(key, wallet);
    pipe.expire(key, this.ttlSec);
    pipe.scard(key);
    const res = await pipe.exec();
    return Number(res?.[2]?.[1] ?? 1);
  }

  async countCluster(mint: string, clusterId: string): Promise<number> {
    const key = `signal:clusters:${mint}`;
    const pipe = redis().pipeline();
    pipe.sadd(key, clusterId);
    pipe.expire(key, this.ttlSec);
    pipe.scard(key);
    const res = await pipe.exec();
    return Number(res?.[2]?.[1] ?? 1);
  }
}
