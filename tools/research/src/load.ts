import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseCsv, num, date } from "./csv.js";

export interface Launch { mint: string; creator: string; createdSlot: number; createdAt: Date | null; symbol: string; migratedAt: Date | null }
export interface RoleRow { mint: string; wallet: string; role: string; slotDelta: number; supplyPct: number; spentSol: number }
export interface FateRow { mint: string; peakMultiple: number; timeToPeakSec: number; lifetimeSec: number; isRug: boolean; volumeSol: number }
export interface EdgeRow { src: string; dst: string; type: "funding" | "cex_deposit" | "co_entry" | "fingerprint"; weight: number; evidenceCount: number }
export interface TradeRow { wallet: string; mint: string; side: "buy" | "sell"; solAmount: number; tokenAmount: number; blockTime: Date | null }

export interface Dataset {
  launches: Launch[];
  roles: RoleRow[];
  fates: Map<string, FateRow>;
  edges: EdgeRow[];
  trades: TradeRow[];
  exclusions: Set<string>;
}

async function readCsv(dir: string, file: string, required = false): Promise<Record<string, string>[]> {
  const path = join(dir, file);
  if (!existsSync(path)) {
    if (required) throw new Error(`нет файла ${path}. Выгрузите соответствующий запрос из research/dune/ в CSV.`);
    return [];
  }
  return parseCsv(await readFile(path, "utf8"));
}

const bool = (v: string | undefined): boolean => v === "true" || v === "1" || v === "t";

export async function loadDataset(dir: string): Promise<Dataset> {
  const [launchRows, roleRows, fateRows, fundRows, cexRows, coRows, tradeRows, exclRows] = await Promise.all([
    readCsv(dir, "launches.csv", true),
    readCsv(dir, "roles.csv", true),
    readCsv(dir, "token_fate.csv"),
    readCsv(dir, "edges_funding.csv"),
    readCsv(dir, "edges_cex.csv"),
    readCsv(dir, "edges_co_entry.csv"),
    readCsv(dir, "wallet_trades.csv"),
    readCsv(dir, "exclusions.csv"),
  ]);

  const edges: EdgeRow[] = [
    ...fundRows.map((r) => ({ src: r["src"] ?? "", dst: r["dst"] ?? "", type: "funding" as const, weight: num(r["weight"]) || 1, evidenceCount: num(r["evidence_count"]) || 1 })),
    ...cexRows.map((r) => ({ src: r["src"] ?? "", dst: r["dst"] ?? "", type: "cex_deposit" as const, weight: num(r["weight"]) || 0.9, evidenceCount: num(r["evidence_count"]) || 1 })),
    ...coRows.map((r) => ({ src: r["src"] ?? "", dst: r["dst"] ?? "", type: "co_entry" as const, weight: num(r["weight"]), evidenceCount: num(r["evidence_count"]) || 1 })),
  ].filter((e) => e.src && e.dst);

  return {
    launches: launchRows.map((r) => ({
      mint: r["mint"] ?? "",
      creator: r["creator"] ?? "",
      createdSlot: num(r["created_slot"]),
      createdAt: date(r["created_at"]),
      symbol: r["symbol"] ?? "",
      migratedAt: date(r["migrated_at"]),
    })),
    roles: roleRows.map((r) => ({
      mint: r["mint"] ?? "",
      wallet: r["wallet"] ?? "",
      role: r["role"] ?? "organic",
      slotDelta: num(r["slot_delta"]),
      supplyPct: num(r["supply_pct"]),
      spentSol: num(r["spent_sol"]),
    })),
    fates: new Map(
      fateRows.map((r) => [
        r["mint"] ?? "",
        {
          mint: r["mint"] ?? "",
          peakMultiple: num(r["peak_multiple"]),
          timeToPeakSec: num(r["time_to_peak_sec"]),
          lifetimeSec: num(r["lifetime_sec"]),
          isRug: bool(r["is_rug"]),
          volumeSol: num(r["volume_sol"]),
        },
      ]),
    ),
    edges,
    trades: tradeRows.map((r) => ({
      wallet: r["wallet"] ?? "",
      mint: r["mint"] ?? "",
      side: (r["side"] === "sell" ? "sell" : "buy") as "buy" | "sell",
      solAmount: num(r["sol_amount"]),
      tokenAmount: num(r["token_amount"]),
      blockTime: date(r["block_time"]),
    })),
    exclusions: new Set(exclRows.map((r) => r["address"] ?? "").filter(Boolean)),
  };
}
