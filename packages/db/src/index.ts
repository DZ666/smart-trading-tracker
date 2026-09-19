import pg from "pg";
import { config } from "@stt/config";

// Лампорты приходят из numeric — парсим в bigint, а не в float.
pg.types.setTypeParser(1700, (v: string) => (v.includes(".") ? Number(v) : BigInt(v)));
pg.types.setTypeParser(20, (v: string) => BigInt(v));

export type Pool = pg.Pool;

let pool: pg.Pool | null = null;

export function getPool(connectionString = config().databaseUrl): pg.Pool {
  pool ??= new pg.Pool({ connectionString, max: 20, application_name: "stt" });
  return pool;
}

export async function closePool(): Promise<void> {
  await pool?.end();
  pool = null;
}

export async function withTx<T>(fn: (c: pg.PoolClient) => Promise<T>, p: pg.Pool = getPool()): Promise<T> {
  const client = await p.connect();
  try {
    await client.query("BEGIN");
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export * from "./repo/index.js";
