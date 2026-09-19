import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { config as loadDotenv } from "dotenv";
import { z } from "zod";
import { solToLamports, type Lamports } from "@stt/core";

/**
 * .env лежит в корне монорепы, а сервисы запускаются из своих папок:
 * `pnpm --filter @stt/indexer start` стартует процесс с cwd в
 * services/indexer. Обычный dotenv.config() ищет файл в cwd, не находит
 * его и молча берёт дефолты — а это хуже ошибки: сервис поднимается,
 * работает и делает не то, что написано в конфиге. Ровно так платный
 * RPC подменялся публичным без единого сообщения.
 *
 * Поэтому ищем ближайший .env вверх по дереву. Файл рядом с сервисом
 * имеет приоритет над корневым: так можно держать отдельные настройки
 * для одного сервиса, не трогая общий конфиг.
 */
export function findEnvFile(startDir = process.cwd()): string | null {
  let dir = startDir;
  for (let depth = 0; depth < 8; depth++) {
    const candidate = join(dir, ".env");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** Какой файл настроек реально подхвачен. Сервисы пишут это в лог при старте. */
export const ENV_FILE = findEnvFile();

loadDotenv(ENV_FILE ? { path: ENV_FILE } : {});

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
  SLIPPAGE_BPS_EXIT: numeric("3000"),
  PAPER_EXTRA_SLIPPAGE_BPS: numeric("500"),
  PAPER_FAILURE_RATE: numeric("0.1"),
  BUY_MAX_ATTEMPTS: numeric("2"),
  SELL_MAX_ATTEMPTS: numeric("5"),
  CONFIRM_TIMEOUT_MS: numeric("30000"),
  SIGNAL_MAX_AGE_MS: numeric("2000"),
  JITO_TIP_LAMPORTS: numeric("0"),
  TRADING_KEYPAIR_PATH: z.string().optional(),

  TP_LEVELS: z.string().default("0.35:0.5,0.6:0.3,0.85:0.2"),
  TRAILING_STOP_PCT: numeric("35"),
  STOP_LOSS_PCT: numeric("50"),
  LIQUIDITY_DROP_PCT: numeric("60"),
  MIN_HOLD_SEC: numeric("3"),
  JUPITER_API_URL: z.string().default("https://api.jup.ag"),
  JUPITER_API_KEY: z.string().optional(),
  JITO_BLOCK_ENGINE_URL: z.string().default(""),
  SENDER_RPC_URL: z.string().default(""),
  PROFIT_SWEEP_THRESHOLD_SOL: numeric("0"),
  COLD_WALLET: z.string().default(""),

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
    slippageBpsExit: number;
    paperExtraSlippageBps: number;
    paperFailureRate: number;
    buyMaxAttempts: number;
    sellMaxAttempts: number;
    confirmTimeoutMs: number;
    signalMaxAgeMs: number;
    jitoTipLamports: Lamports;
    keypairPath?: string;
    jupiterApiUrl: string;
    jupiterApiKey?: string;
    jitoBlockEngineUrl: string;
    senderRpcUrl: string;
  };
  exit: {
    /** уровни тейков как доля от median_dev_exit_multiple кластера */
    levels: { atFraction: number; sellFraction: number }[];
    trailingStopPct: number;
    stopLossPct: number;
    liquidityDropPct: number;
    minHoldSec: number;
  };
  sweep: { thresholdSol: number; coldWallet: string };
  alerts: { telegramToken?: string; telegramChatId?: string; killSwitchFile: string };
}

/**
 * Уровни тейков задаются как "доля_от_dev_exit:доля_позиции", через запятую.
 * Раздел 8 ТЗ: уровни привязаны к median_dev_exit_multiple кластера
 * и ВСЕГДА ниже него — вся прибыль стратегии в том, что мы вышли раньше.
 */
function parseLevels(raw: string): { atFraction: number; sellFraction: number }[] {
  const levels = raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [at, sell] = part.split(":");
      return { atFraction: Number(at), sellFraction: Number(sell) };
    })
    .filter((l) => Number.isFinite(l.atFraction) && Number.isFinite(l.sellFraction))
    .sort((a, b) => a.atFraction - b.atFraction);

  for (const l of levels) {
    if (l.atFraction >= 1) {
      throw new Error(
        `TP_LEVELS: уровень ${l.atFraction} не ниже множителя выхода кластера. ` +
          `Выходить на нём же или позже — значит продавать в уже падающий рынок.`,
      );
    }
  }
  return levels;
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

  // Относительный путь к ключу считаем от папки с .env, а не от cwd:
  // сервисы запускаются из своих директорий, и "trading-wallet.json"
  // означал бы разный файл для каждого процесса.
  const keypairPath = e.TRADING_KEYPAIR_PATH
    ? isAbsolute(e.TRADING_KEYPAIR_PATH)
      ? e.TRADING_KEYPAIR_PATH
      : resolve(ENV_FILE ? dirname(ENV_FILE) : process.cwd(), e.TRADING_KEYPAIR_PATH)
    : undefined;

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
      slippageBpsExit: e.SLIPPAGE_BPS_EXIT,
      paperExtraSlippageBps: e.PAPER_EXTRA_SLIPPAGE_BPS,
      paperFailureRate: e.PAPER_FAILURE_RATE,
      buyMaxAttempts: e.BUY_MAX_ATTEMPTS,
      sellMaxAttempts: e.SELL_MAX_ATTEMPTS,
      confirmTimeoutMs: e.CONFIRM_TIMEOUT_MS,
      signalMaxAgeMs: e.SIGNAL_MAX_AGE_MS,
      jitoTipLamports: BigInt(Math.round(e.JITO_TIP_LAMPORTS)),
      ...(keypairPath ? { keypairPath } : {}),
      jupiterApiUrl: e.JUPITER_API_URL,
      ...(e.JUPITER_API_KEY ? { jupiterApiKey: e.JUPITER_API_KEY } : {}),
      jitoBlockEngineUrl: e.JITO_BLOCK_ENGINE_URL,
      senderRpcUrl: e.SENDER_RPC_URL,
    },
    exit: {
      levels: parseLevels(e.TP_LEVELS),
      trailingStopPct: e.TRAILING_STOP_PCT,
      stopLossPct: e.STOP_LOSS_PCT,
      liquidityDropPct: e.LIQUIDITY_DROP_PCT,
      minHoldSec: e.MIN_HOLD_SEC,
    },
    sweep: { thresholdSol: e.PROFIT_SWEEP_THRESHOLD_SOL, coldWallet: e.COLD_WALLET },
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
