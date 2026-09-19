import { config, type AppConfig } from "@stt/config";
import { JsonRpcProvider } from "./free/json-rpc.js";
import { PollingBlockStream } from "./free/polling-stream.js";
import { YellowstoneStream } from "./paid/yellowstone-stream.js";
import type { RpcProvider, TxStream } from "./types.js";

export * from "./types.js";
export { JsonRpcProvider, SkippedSlotError, RateLimitedError, BadEndpointError } from "./free/json-rpc.js";
export { PollingBlockStream } from "./free/polling-stream.js";
export { RateLimiter } from "./free/rate-limiter.js";
export { YellowstoneStream, YellowstoneNotInstalledError } from "./paid/yellowstone-stream.js";

export function createRpcProvider(cfg: AppConfig = config()): RpcProvider {
  if (cfg.rpc.provider === "helius" && cfg.rpc.heliusApiKey) {
    // Скорость берём из конфига как есть, а не задираем принудительно:
    // тарифы Helius различаются на порядок (free 10 rps, developer 50,
    // business 200), и навязанные 50 на бесплатном тарифе означают
    // сплошные 429. Лимитер всё равно подстроится вниз, но стартовать
    // с заведомо неверного числа незачем.
    return new JsonRpcProvider(`https://mainnet.helius-rpc.com/?api-key=${cfg.rpc.heliusApiKey}`, {
      maxRps: cfg.rpc.maxRps,
      name: "helius",
      isPaid: true,
    });
  }
  return new JsonRpcProvider(cfg.rpc.httpUrl, { maxRps: cfg.rpc.maxRps, name: "public-rpc" });
}

export function createStream(rpc: RpcProvider, cfg: AppConfig = config()): TxStream {
  if (cfg.stream.provider === "yellowstone" && cfg.stream.endpoint) {
    return new YellowstoneStream({
      endpoint: cfg.stream.endpoint,
      ...(cfg.stream.token ? { token: cfg.stream.token } : {}),
    });
  }
  return new PollingBlockStream(rpc);
}
