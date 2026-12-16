/**
 * Cola de trabajos sobre PostgreSQL que respeta el reloj simulado (D-04, T-0.2).
 * Todo efecto externo se encola en la misma transacción que el cambio de estado (outbox).
 * El worker los ejecuta al vencer; en QA, POST /qa/reloj también dispara los vencidos al avanzar.
 *
 * Nota de implementación: pg-boss calcula los vencimientos con la hora del servidor de PostgreSQL,
 * no con el reloj simulado; por eso la cola es propia (misma idea: tabla + SKIP LOCKED).
 */
import { Db, pool, q } from './db';
import { reloj } from './reloj';
import { log } from './log';

export type Manejador = (payload: any, ctx: { ejecutarEn: Date; id: number }) => Promise<void>;
const manejadores = new Map<string, Manejador>();

export function registrarManejador(tipo: string, fn: Manejador) {
  manejadores.set(tipo, fn);
}

export async function encolar(
  db: Db,
  tipo: string,
  payload: unknown = {},
  opciones: { ejecutarEn?: Date; claveUnica?: string } = {},
): Promise<void> {
  await db.query(
    `INSERT INTO trabajo (tipo, ejecutar_en, payload, clave_unica) VALUES ($1,$2,$3,$4)
     ON CONFLICT (clave_unica) DO NOTHING`,
    [tipo, opciones.ejecutarEn ?? reloj.now(), JSON.stringify(payload), opciones.claveUnica ?? null],
  );
}

/**
 * Reintentos por tipo: el correo y WhatsApp se reintentan a 1, 5 y 15 min del primer envío (AC-8.1-05, PAR-25);
 * el resto, cada minuto hasta 5 intentos.
 */
const ESPERAS_MIN: Record<string, number[]> = { 'correo.enviar': [1, 5, 15], 'whatsapp.enviar': [1, 5, 15] };

export function siguienteIntento(tipo: string, intentos: number, programado: Date, ahora: Date): Date | null {
  const esperas = ESPERAS_MIN[tipo];
  if (!esperas) return intentos >= 5 ? null : new Date(ahora.getTime() + 60_000);
  if (intentos > esperas.length) return null;
  const base = programado.getTime() - (intentos > 1 ? esperas[intentos - 2] : 0) * 60_000;
  return new Date(base + esperas[intentos - 1] * 60_000);
}

let procesando = false;

/** Ejecuta los trabajos vencidos según el reloj, en orden de vencimiento. Devuelve cuántos ejecutó. */
export async function procesarVencidos(limite = 500): Promise<number> {
  if (procesando) return 0;
  procesando = true;
  let n = 0;
  try {
    for (;;) {
      await reloj.refrescar(pool);
      const ahora = reloj.now();
      const c = await pool.connect();
      let hecho = false;
      try {
        await c.query('BEGIN');
        const [t] = await q<{ id: number; tipo: string; payload: unknown; ejecutar_en: Date; intentos: number }>(
          c,
          `SELECT id, tipo, payload, ejecutar_en, intentos FROM trabajo
           WHERE estado = 'pendiente' AND ejecutar_en <= $1
           ORDER BY ejecutar_en, id LIMIT 1 FOR UPDATE SKIP LOCKED`,
          [ahora],
        );
        if (!t) {
          await c.query('COMMIT');
          break;
        }
        const fn = manejadores.get(t.tipo);
        try {
          if (!fn) throw new Error(`Sin manejador para ${t.tipo}`);
          await fn(t.payload, { ejecutarEn: t.ejecutar_en, id: t.id });
          await c.query(`UPDATE trabajo SET estado='hecho', intentos=intentos+1, terminado_en=now() WHERE id=$1`, [t.id]);
        } catch (e) {
          const intentos = t.intentos + 1;
          const prox = siguienteIntento(t.tipo, intentos, t.ejecutar_en, ahora);
          await c.query(
            `UPDATE trabajo SET intentos=$2, ultimo_error=$3, estado=$4, ejecutar_en=$5 WHERE id=$1`,
            [t.id, intentos, String((e as Error).message ?? e), prox ? 'pendiente' : 'fallido', prox ?? t.ejecutar_en],
          );
          log.warn('trabajo_fallido', { id: t.id, tipo: t.tipo, intentos, error: String((e as Error).message) });
        }
        await c.query('COMMIT');
        hecho = true;
        n++;
      } catch (e) {
        await c.query('ROLLBACK').catch(() => undefined);
        throw e;
      } finally {
        c.release();
      }
      if (!hecho || n >= limite) break;
    }
  } finally {
    procesando = false;
  }
  return n;
}
