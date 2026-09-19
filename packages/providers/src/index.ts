import { config, type AppConfig } from "@stt/config";
import { JsonRpcProvider } from "./free/json-rpc.js";
import { PollingBlockStream } from "./free/polling-stream.js";
import { YellowstoneStream } from "./paid/yellowstone-stream.js";
import type { RpcProvider, TxStream } from "./types.js";

export * from "./types.js";
export { JsonRpcProvider, SkippedSlotError } from "./free/json-rpc.js";
export { PollingBlockStream } from "./free/polling-stream.js";
export { RateLimiter } from "./free/rate-limiter.js";
export { YellowstoneStream, YellowstoneNotInstalledError } from "./paid/yellowstone-stream.js";

export function createRpcProvider(cfg: AppConfig = config()): RpcProvider {
  if (cfg.rpc.provider === "helius" && cfg.rpc.heliusApiKey) {
    return new JsonRpcProvider(`https://mainnet.helius-rpc.com/?api-key=${cfg.rpc.heliusApiKey}`, {
      maxRps: Math.max(cfg.rpc.maxRps, 50),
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
