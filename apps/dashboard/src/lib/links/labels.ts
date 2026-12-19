import { EXCLUDED_SET, SYSTEM_ADDRESSES } from "@stt/core";

/**
 * Известные биржевые и сервисные адреса — правило остановки №1.
 * Узел рисуется, но обход дальше не идёт.
 *
 * Списки исключений для кластеризации (EXCLUDED_SET в @stt/core)
 * переиспользуются как есть и не меняются: здесь только то, чего там
 * нет по смыслу — горячие кошельки бирж. Для кластеризации они не
 * нужны (туда попадают программы), а для ручного обхода это главный
 * ограничитель: без них любая цепочка за два прыжка упирается в Binance
 * и дальше разрастается на весь мир.
 */
export const CEX_ADDRESSES: Record<string, string> = {
  "5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9": "Binance",
  "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM": "Binance 2",
  "2ojv9BAiHUrvsm9gxDe7fJSzbNZSJcxZvf8dqmWGHG8S": "Binance 3",
  AC5RDfQFmDS1deWZos921JfqscXdByf8BKHs5ACWjtW2: "Bybit",
  "42brAgAVNzMBP7aaktPvAmBSPEkehnFQejiZc53EpJFd": "Bybit 2",
  "5VfaP2pFa8dL5KHVKvLDaGYWTDF6MGvQzSjdRLhVhyaq": "OKX",
  "9un5wqE3q4oCjyrDkwsdD48KteCJitQX5978Vh7KKxHo": "OKX 2",
  H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS: "Coinbase",
  "2AQdpHJ2JpcEgPiATUXjQxA8QmafFegfQwSLWSprPicm": "Coinbase 2",
  GJRs4FwHtemZ5ZE9x3FNvJ8TMwitKTh21yxdRPqn7HFo: "Coinbase 3",
  "6QJzieMYfp7yr3EdrePaQoG3Ghxs2wM98xSLRu8Xh56U": "Kraken",
  ASTyfSima4LLAdDgoFGkgqoKowG1LZFDr9fAQrg7iaJZ: "MEXC",
  AobVSwdW9BbpMdJvTqeCN4hPAmh4rHm7vwLnQ5ATSyrS: "Gate.io",
  u6PJ8DtQuPFnfmwHbGFULQ4u4EgjDiyYKjVEsynXq2w: "Gate.io 2",
  "3gd3dqgtJ4jWfBfLYTX67DALFetjc5iS72sCgRhCkW2u": "Bitget",
};

/** Адреса-миксеры: узел помечается «след обрывается здесь». */
export const MIXER_ADDRESSES: Record<string, string> = {
  // Список намеренно короткий. Команды мемкоинов миксерами почти не
  // пользуются — им дешевле завести свежий кошелёк. Сопоставление по
  // сумме и времени можно навесить позже, не переделывая граф.
};

/** Человекочитаемые имена для инфраструктуры из EXCLUDED_SET. */
const SERVICE_LABELS: Record<string, string> = {
  [SYSTEM_ADDRESSES.JUPITER_V6]: "Jupiter v6",
  [SYSTEM_ADDRESSES.PUMP_FUN_FEE]: "pump.fun fee",
  [SYSTEM_ADDRESSES.WSOL]: "WSOL",
  [SYSTEM_ADDRESSES.SYSTEM_PROGRAM]: "System Program",
  [SYSTEM_ADDRESSES.TOKEN_PROGRAM]: "Token Program",
  [SYSTEM_ADDRESSES.TOKEN_2022]: "Token-2022",
  [SYSTEM_ADDRESSES.ATA_PROGRAM]: "ATA Program",
};

export type NodeKind = "wallet" | "cex" | "service" | "hub" | "mixer";

export interface Classification {
  kind: NodeKind;
  label: string | null;
  /** Раскрытие вручную имеет смысл: узел может быть кошельком команды. */
  expandable: boolean;
  stopReason: string | null;
}

export function classifyAddress(address: string): Classification {
  const cex = CEX_ADDRESSES[address];
  if (cex !== undefined) {
    return {
      kind: "cex",
      label: cex,
      // Внутри биржи движения не попадают в блокчейн: сколько уровней ни
      // разворачивай, продолжения цепочки не будет.
      expandable: false,
      stopReason: "биржевой адрес — движения внутри биржи не в блокчейне",
    };
  }

  const mixer = MIXER_ADDRESSES[address];
  if (mixer !== undefined) {
    return { kind: "mixer", label: mixer, expandable: false, stopReason: "миксер — след обрывается здесь" };
  }

  if (EXCLUDED_SET.has(address)) {
    return {
      kind: "service",
      label: SERVICE_LABELS[address] ?? "сервисный адрес",
      expandable: false,
      stopReason: "сервисный адрес из списка исключений",
    };
  }

  return { kind: "wallet", label: null, expandable: true, stopReason: null };
}

export const short = (a: string): string => `${a.slice(0, 4)}…${a.slice(-4)}`;
