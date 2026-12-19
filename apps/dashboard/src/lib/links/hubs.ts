import { query } from "@/lib/db";

/**
 * Частотный справочник адресов-перекрёстков.
 *
 * Обход идёт вширь по переводам SOL, и есть адреса, до которых два
 * прыжка практически от любого старта: раздатчики, фандеры ATA, вольты
 * DEX, горячие кошельки бирж. Они попадают в граф из каждого запуска и
 * съедают бюджет адресов, ничего не объясняя.
 *
 * Порог по степени внутри одного запуска (hubThreshold) такое не ловит:
 * в конкретном обходе у перекрёстка может быть три контрагента. Признак
 * виден только на всех запусках сразу — адрес встречается при РАЗНЫХ
 * корнях. Одинаковые корни не считаются: повторный обход того же
 * кошелька не делает его соседей сервисными.
 */

export interface HubRow {
  address: string;
  runs: number;
  roots: number;
  max_degree: number;
  manual: boolean;
  note: string | null;
}

/** Пересчёт частот по снимкам всех запусков. Дёшево, зовётся после обхода. */
export async function refreshHubs(): Promise<void> {
  await query(
    `INSERT INTO link_hub (address, runs, roots, max_degree, updated_at)
     SELECT n.address,
            count(DISTINCT n.run_id)::int,
            count(DISTINCT r.root)::int,
            max(n.degree)::int,
            now()
       FROM link_node n
       JOIN link_run  r ON r.id = n.run_id
      WHERE n.address <> r.root
      GROUP BY n.address
     ON CONFLICT (address) DO UPDATE
        SET runs       = EXCLUDED.runs,
            roots      = EXCLUDED.roots,
            max_degree = EXCLUDED.max_degree,
            updated_at = now()`,
  );
}

/** Порог: во скольких разных корнях адрес должен всплыть, чтобы считаться сервисным. */
export const HUB_MIN_ROOTS = 3;

/**
 * Множество адресов, которые не надо раскрывать.
 *
 * Ручная пометка сильнее статистики: её ставят как раз там, где правило
 * промахнулось. Обратной пометки нет намеренно — если адрес помечен
 * руками, он не должен «размечаться» следующим пересчётом.
 */
export async function loadServiceSet(minRoots = HUB_MIN_ROOTS): Promise<Map<string, HubRow>> {
  const rows = await query<HubRow>(
    `SELECT address, runs, roots, max_degree, manual, note
       FROM link_hub
      WHERE manual OR roots >= $1`,
    [minRoots],
  );
  return new Map(rows.map((r) => [r.address, r]));
}

/** Список для экрана: кто чаще всего мешается. */
export const listHubs = (limit = 100): Promise<HubRow[]> =>
  query<HubRow>(
    `SELECT address, runs, roots, max_degree, manual, note
       FROM link_hub
      WHERE manual OR roots > 1
      ORDER BY manual DESC, roots DESC, runs DESC
      LIMIT $1`,
    [limit],
  );

/** Ручная пометка «сервисный» / снятие пометки из карточки узла. */
export const setManualHub = (address: string, manual: boolean, note: string | null): Promise<unknown> =>
  query(
    `INSERT INTO link_hub (address, manual, note) VALUES ($1, $2, $3)
     ON CONFLICT (address) DO UPDATE SET manual = EXCLUDED.manual,
                                         note   = COALESCE(EXCLUDED.note, link_hub.note),
                                         updated_at = now()`,
    [address, manual, note],
  );
