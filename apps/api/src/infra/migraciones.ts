import fs from 'node:fs';
import path from 'node:path';
import { adminPool } from './db';
import { log } from './log';

/** Aplica las migraciones SQL pendientes con el rol propietario (bloqueo asesor para varias réplicas). */
export async function migrar(): Promise<void> {
  const db = adminPool();
  const c = await db.connect();
  try {
    await c.query('SELECT pg_advisory_lock(424242)');
    await c.query('CREATE TABLE IF NOT EXISTS migracion (nombre text PRIMARY KEY, aplicada_en timestamptz NOT NULL DEFAULT now())');
    const dir = path.join(__dirname, 'sql');
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
      const ya = await c.query('SELECT 1 FROM migracion WHERE nombre = $1', [f]);
      if (ya.rowCount) continue;
      await c.query('BEGIN');
      try {
        await c.query(fs.readFileSync(path.join(dir, f), 'utf8'));
        await c.query('INSERT INTO migracion (nombre) VALUES ($1)', [f]);
        await c.query('COMMIT');
        log.info('migracion_aplicada', { archivo: f });
      } catch (e) {
        await c.query('ROLLBACK');
        throw e;
      }
    }
    // Particiones de auditoría: 6 años hacia atrás (para conservar 5) y 13 meses hacia adelante
    await c.query(`SELECT crear_particiones_auditoria((now() - interval '6 years')::date, (now() + interval '13 months')::date)`);
    await c.query(`SELECT crear_particiones_auditoria('2020-01-01'::date, '2028-12-01'::date)`);
  } finally {
    await c.query('SELECT pg_advisory_unlock(424242)').catch(() => undefined);
    c.release();
  }
}
