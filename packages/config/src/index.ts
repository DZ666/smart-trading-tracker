import { config as loadDotenv } from "dotenv";
import { z } from "zod";
import { solToLamports, type Lamports } from "@stt/core";

loadDotenv();

const numeric = (def: string) => z.coerce.number().default(Number(def));

const schema = z.object({
  TRADING_MODE: z.enum(["dry-run", "paper", "live"]).default("dry-run"),

  RPC_PROVIDER: z.enum(["free", "helius"]).default("free"),
  RPC_HTTP_URL: z.string().url().default("https://api.mainnet-beta.solana.com"),
  RPC_WS_URL: z.string().default("wss://api.mainnet-beta.solana.com"),
  RPC_MAX_RPS: numeric("4"),
  HELIUS_API_KEY: z.string().optional(),

  STREAM_PROVIDER: z.enum(["polling", "yellowstone"]).default("polling"),
  YELLOWSTONE_ENDPOINT: z.string().optional(),
  YELLOWSTONE_TOKEN: z.string().optional(),

  DATABASE_URL: z.string().default("postgres://stt:stt@localhost:5433/stt"),
  REDIS_URL: z.string().default("redis://localhost:6380"),

  MAX_POSITION_SOL: numeric("0.05"),
  MAX_POSITION_PCT_OF_BANK: numeric("2"),
  MAX_OPEN_POSITIONS: numeric("3"),
  MAX_TRADES_PER_HOUR: numeric("20"),
  MAX_TRADES_PER_DAY: numeric("100"),
  DAILY_LOSS_LIMIT_SOL: numeric("0.5"),
  MAX_TOTAL_EXPOSURE_SOL: numeric("0.3"),
  MIN_SOL_RESERVE: numeric("0.05"),

  SLIPPAGE_BPS: numeric("1500"),
  SIGNAL_MAX_AGE_MS: numeric("2000"),
  JITO_TIP_LAMPORTS: numeric("0"),
  TRADING_KEYPAIR_PATH: z.string().optional(),

  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_CHAT_ID: z.string().optional(),
  KILL_SWITCH_FILE: z.string().default("./.kill-switch"),
});

export type RawEnv = z.infer<typeof schema>;

export interface RiskLimits {
  maxPosition: Lamports;
  maxPositionPctOfBank: number;
  maxOpenPositions: number;
  maxTradesPerHour: number;
  maxTradesPerDay: number;
  dailyLossLimit: Lamports;
  maxTotalExposure: Lamports;
  minSolReserve: Lamports;
}

export interface AppConfig {
  mode: RawEnv["TRADING_MODE"];
  rpc: {
    provider: RawEnv["RPC_PROVIDER"];
    httpUrl: string;
    wsUrl: string;
    maxRps: number;
    heliusApiKey?: string;
  };
  stream: {
    provider: RawEnv["STREAM_PROVIDER"];
    endpoint?: string;
    token?: string;
  };
  databaseUrl: string;
  redisUrl: string;
  risk: RiskLimits;
  execution: {
    slippageBps: number;
    signalMaxAgeMs: number;
    jitoTipLamports: Lamports;
    keypairPath?: string;
  };
  alerts: { telegramToken?: string; telegramChatId?: string; killSwitchFile: string };
}

let cached: AppConfig | null = null;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const e = schema.parse(env);

  // Платные модули включаются только при наличии ключа — иначе тихо падаем на free.
  const rpcProvider = e.RPC_PROVIDER === "helius" && !e.HELIUS_API_KEY ? "free" : e.RPC_PROVIDER;
  const streamProvider =
    e.STREAM_PROVIDER === "yellowstone" && !e.YELLOWSTONE_ENDPOINT ? "polling" : e.STREAM_PROVIDER;

  if (e.TRADING_MODE === "live" && !e.TRADING_KEYPAIR_PATH) {
    throw new Error("TRADING_MODE=live требует TRADING_KEYPAIR_PATH (раздел 9 ТЗ)");
  }

  const cfg: AppConfig = {
    mode: e.TRADING_MODE,
    rpc: {
      provider: rpcProvider,
      httpUrl: e.RPC_HTTP_URL,
      wsUrl: e.RPC_WS_URL,
      maxRps: e.RPC_MAX_RPS,
      ...(e.HELIUS_API_KEY ? { heliusApiKey: e.HELIUS_API_KEY } : {}),
    },
    stream: {
      provider: streamProvider,
      ...(e.YELLOWSTONE_ENDPOINT ? { endpoint: e.YELLOWSTONE_ENDPOINT } : {}),
      ...(e.YELLOWSTONE_TOKEN ? { token: e.YELLOWSTONE_TOKEN } : {}),
    },
    databaseUrl: e.DATABASE_URL,
    redisUrl: e.REDIS_URL,
    risk: {
      maxPosition: solToLamports(e.MAX_POSITION_SOL),
      maxPositionPctOfBank: e.MAX_POSITION_PCT_OF_BANK,
      maxOpenPositions: e.MAX_OPEN_POSITIONS,
      maxTradesPerHour: e.MAX_TRADES_PER_HOUR,
      maxTradesPerDay: e.MAX_TRADES_PER_DAY,
      dailyLossLimit: solToLamports(e.DAILY_LOSS_LIMIT_SOL),
      maxTotalExposure: solToLamports(e.MAX_TOTAL_EXPOSURE_SOL),
      minSolReserve: solToLamports(e.MIN_SOL_RESERVE),
    },
    execution: {
      slippageBps: e.SLIPPAGE_BPS,
      signalMaxAgeMs: e.SIGNAL_MAX_AGE_MS,
      jitoTipLamports: BigInt(Math.round(e.JITO_TIP_LAMPORTS)),
      ...(e.TRADING_KEYPAIR_PATH ? { keypairPath: e.TRADING_KEYPAIR_PATH } : {}),
    },
    alerts: {
      ...(e.TELEGRAM_BOT_TOKEN ? { telegramToken: e.TELEGRAM_BOT_TOKEN } : {}),
      ...(e.TELEGRAM_CHAT_ID ? { telegramChatId: e.TELEGRAM_CHAT_ID } : {}),
      killSwitchFile: e.KILL_SWITCH_FILE,
    },
  };
  return cfg;
}

export function config(): AppConfig {
  cached ??= loadConfig();
  return cached;
}
