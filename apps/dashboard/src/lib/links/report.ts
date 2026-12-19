import type { LinkEdge, LinkNode } from "@/components/link-graph";
import type { Summary } from "./summary";

/**
 * Текстовый отчёт по схеме — чтобы её можно было передать целиком:
 * в переписку, в заметки, в разговор с моделью.
 *
 * Не дамп графа, а выжимка. Полный список из тысяч рёбер бесполезен
 * любому читателю: он не помещается ни в голову, ни в окно контекста.
 * Поэтому здесь только то, из чего делаются выводы, — конечные точки,
 * главный маршрут, ценные адреса, — и каждый раздел урезан по верху.
 *
 * Адреса пишутся целиком: сокращённый вид годится для схемы, но по
 * нему нельзя ни проверить в обозревателе, ни запустить новый обход.
 */

const LAMPORTS = 1e9;

export interface ReportInput {
  root: string;
  status: string;
  createdAt: string;
  params: Record<string, unknown>;
  nodes: LinkNode[];
  edges: LinkEdge[];
  summary: Summary;
  creators: Record<string, { tokens: number; migrated: number }>;
  holdings: Record<string, { mint_count: number; sol_lamports: string }>;
  progress: Record<string, unknown>;
}

const sol = (v: string | bigint | number): string => {
  const n = typeof v === "bigint" ? Number(v) : Number(v);
  const value = n / LAMPORTS;
  return value >= 1 ? value.toFixed(3) : value.toFixed(6);
};

const when = (v: string | null): string =>
  v ? v.slice(0, 19).replace("T", " ") : "—";

/** Чем адрес примечателен — в одну строку, только факты. */
function marks(address: string, input: ReportInput): string {
  const out: string[] = [];
  const c = input.creators[address];
  const h = input.holdings[address];
  if (c) out.push(`создал токенов: ${c.tokens} (мигрировало ${c.migrated})`);
  if (h && h.mint_count > 0) out.push(`токенов на балансе: ${h.mint_count}`);
  if (h) out.push(`остаток: ${sol(h.sol_lamports)} SOL`);
  return out.length > 0 ? ` — ${out.join(", ")}` : "";
}

export function buildReport(input: ReportInput): string {
  const { summary } = input;
  const lines: string[] = [];

  lines.push(`# Схема связей кошелька`);
  lines.push("");
  lines.push(`Стартовый адрес: ${input.root}`);
  lines.push(`Запуск: ${when(input.createdAt)}, статус: ${input.status}`);
  lines.push(
    `Узлов: ${input.nodes.length}, связей: ${input.edges.length}, `
    + `обработано адресов: ${input.progress["processed"] ?? "?"}, `
    + `найдено переводов: ${input.progress["transfers"] ?? "?"}`,
  );
  lines.push(
    `Параметры обхода: ${Object.entries(input.params)
      .filter(([, v]) => v !== null)
      .map(([k, v]) => `${k}=${String(v)}`)
      .join(", ")}`,
  );
  lines.push("");

  lines.push(`## Итог`);
  lines.push(
    `Конечных точек: ${summary.terminals.length}. `
    + `Концентрация (доля крупнейшей): ${(summary.concentration * 100).toFixed(0)}%. `
    + `Не раскрыто узлов: ${summary.unresolvedCount}.`,
  );
  if (summary.unresolvedCount > 0) {
    lines.push(
      `ВАЖНО: обход не закончен — ${summary.stopReasons
        .map((r) => `${r.reason} (${r.count})`)
        .join("; ")}. `
      + `Адреса с пометкой «не раскрыт» могут быть конечными только по этой причине.`,
    );
  }
  lines.push("");

  if (summary.route.length > 0) {
    lines.push(`## Главный маршрут (по наибольшей сумме на каждом шаге)`);
    lines.push(`0. старт: ${input.root}${marks(input.root, input)}`);
    summary.route.slice(0, 15).forEach((r, i) => {
      const hops = r.hops > 1 ? `, через ${r.hops - 1} прослоек` : "";
      lines.push(
        `${i + 1}. ${r.to}${marks(r.to, input)}`
        + `\n   ← ${sol(r.lamports)} SOL${hops}, ${when(r.at)}`,
      );
    });
    lines.push("");
  }

  lines.push(`## Конечные точки — куда пришли деньги`);
  for (const t of summary.terminals.slice(0, 15)) {
    lines.push(
      `- ${t.address} — ${sol(t.lamports)} SOL `
      + `(${(t.share * 100).toFixed(1)}%, источников: ${t.sources}`
      + `${t.unresolved ? ", НЕ РАСКРЫТ" : ""})`
      + `${t.node ? `, тип: ${t.node.kind}` : ""}`
      + marks(t.address, input),
    );
  }
  lines.push("");

  const valuable = input.nodes.filter(
    (n) =>
      n.kind === "wallet"
      && Number(input.holdings[n.address]?.sol_lamports ?? 0) / LAMPORTS < 50_000
      && ((input.creators[n.address]?.tokens ?? 0) > 0
        || (input.holdings[n.address]?.mint_count ?? 0) > 0
        || Number(input.holdings[n.address]?.sol_lamports ?? 0) / LAMPORTS >= 1),
  );
  if (valuable.length > 0) {
    lines.push(`## Ценные адреса (остаток, токены, запуски)`);
    for (const n of valuable.slice(0, 25)) {
      lines.push(`- ${n.address}${marks(n.address, input)}`);
    }
    lines.push("");
  }

  const top = [...input.edges]
    .sort((a, b) => Number(BigInt(b.lamports) - BigInt(a.lamports)))
    .slice(0, 25);
  lines.push(`## Крупнейшие переводы`);
  for (const e of top) {
    const hops = e.hops > 1 ? ` (через ${e.hops - 1} прослоек)` : "";
    lines.push(
      `- ${e.src} -> ${e.dst}: ${sol(e.lamports)} SOL, `
      + `переводов: ${e.transfers}${hops}, ${when(e.first_at)}`,
    );
  }
  lines.push("");

  lines.push(
    `Данные: обход истории переводов SOL через getSignaturesForAddress. `
    + `Токены на балансе — на момент проверки. Сокращений нет, адреса полные.`,
  );

  return lines.join("\n");
}

/** Просто список адресов — когда нужен вход для другого инструмента. */
export function buildAddressList(nodes: LinkNode[]): string {
  return nodes.map((n) => n.address).join("\n");
}
