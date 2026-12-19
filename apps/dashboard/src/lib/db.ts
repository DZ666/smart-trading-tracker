import pg from "pg";

/**
 * Раздел 12.4 ТЗ: данные берутся напрямую из Postgres через тонкий
 * API-слой. Отдельного бэкенда под дашборд не нужно — это лишний
 * процесс, который будет расходиться с реальными таблицами.
 */
pg.types.setTypeParser(1700, (v: string) => (v.includes(".") ? Number(v) : v));
pg.types.setTypeParser(20, (v: string) => v);

declare global {
  // eslint-disable-next-line no-var
  var __sttPool: pg.Pool | undefined;
}

export function pool(): pg.Pool {
  globalThis.__sttPool ??= new pg.Pool({
    connectionString: process.env.DATABASE_URL ?? "postgres://stt:stt@localhost:5433/stt",
    // Обход «Связей» живёт в этом же процессе и постоянно ходит в базу
    // (кеш подписей, запись переводов, снимки). Пяти соединений на
    // страницу хватало, на страницу плюс фоновые обходы — нет: они
    // выедают пул, и любой новый запрос молча ждёт свободного клиента.
    max: 20,
    // Ждать соединение вечно нельзя: снаружи это выглядит как зависший
    // интерфейс без единого сообщения об ошибке.
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
    application_name: "stt-dashboard",
  });
  return globalThis.__sttPool;
}

export async function query<T extends pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> {
  const { rows } = await pool().query<T>(sql, params);
  return rows;
}

export const LAMPORTS = 1_000_000_000;

export function sol(value: string | number | null | undefined, digits = 3): string {
  if (value === null || value === undefined) return "—";
  return (Number(value) / LAMPORTS).toFixed(digits);
}

export function pct(value: number | null | undefined, digits = 0): string {
  if (value === null || value === undefined) return "—";
  return `${(value * 100).toFixed(digits)}%`;
}
