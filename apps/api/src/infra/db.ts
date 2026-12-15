import { Pool, PoolClient, QueryResultRow, types } from 'pg';
import { config } from '../config';

// int8 como número (los conteos de esta aplicación caben en Number)
types.setTypeParser(20, (v) => parseInt(v, 10));
// date como texto "AAAA-MM-DD" (sin conversión de zona)
types.setTypeParser(1082, (v) => v);

export const pool = new Pool({ connectionString: config.databaseUrl, max: 20 });
let poolAdmin: Pool | null = null;
export function adminPool(): Pool {
  if (!poolAdmin) poolAdmin = new Pool({ connectionString: config.databaseUrlAdmin, max: 5 });
  return poolAdmin;
}

export type Db = Pool | PoolClient;

export async function q<T extends QueryResultRow = any>(db: Db, sql: string, params: unknown[] = []): Promise<T[]> {
  const r = await db.query<T>(sql, params as any[]);
  return r.rows;
}

export async function uno<T extends QueryResultRow = any>(db: Db, sql: string, params: unknown[] = []): Promise<T | undefined> {
  return (await q<T>(db, sql, params))[0];
}

/** Ejecuta fn dentro de una transacción. Con `aislamiento` se puede pedir SERIALIZABLE. */
export async function tx<T>(fn: (c: PoolClient) => Promise<T>, aislamiento?: 'SERIALIZABLE' | 'REPEATABLE READ'): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query(aislamiento ? `BEGIN ISOLATION LEVEL ${aislamiento}` : 'BEGIN');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}
