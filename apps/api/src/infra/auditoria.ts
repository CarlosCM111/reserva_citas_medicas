/**
 * Registro de auditoría (HU-9.1, RF-016). Se escribe en la misma transacción que la acción
 * cuando la hay (parámetro db). La tabla es de solo inserción para el rol de la aplicación.
 * Nunca guarda contraseñas, hashes, tokens ni datos de tarjeta (se filtran con limpiar()).
 */
import { formatoFecha, formatoHoraSegundos, Resultado } from '@medireserva/mensajes';
import { Db, pool } from './db';
import { reloj } from './reloj';
import { uuid7 } from './util';
import { limpiar } from './log';

export interface Actor {
  usuarioId?: string | null;
  rol?: string | null;
  ip?: string | null;
}

export interface EventoAuditoria {
  accion: string;
  entidad?: string;
  entidadId?: string | null;
  sedeId?: string | null;
  antes?: unknown;
  despues?: unknown;
  resultado: Resultado;
  detalle?: unknown;
}

export async function auditar(actor: Actor, ev: EventoAuditoria, db: Db = pool, zona = 'America/Bogota'): Promise<void> {
  const ahora = reloj.now();
  await db.query(
    `INSERT INTO auditoria (id, utc, hora_sede, usuario_id, rol, ip, accion, entidad, entidad_id, sede_id, antes, despues, resultado, detalle)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [
      uuid7(ahora.getTime()),
      ahora,
      `${formatoFecha(ahora, zona)} ${formatoHoraSegundos(ahora, zona)}`,
      actor.usuarioId ?? null,
      actor.rol ?? null,
      actor.ip ?? null,
      ev.accion,
      ev.entidad ?? null,
      ev.entidadId ?? null,
      ev.sedeId ?? null,
      ev.antes === undefined ? null : JSON.stringify(limpiar(ev.antes)),
      ev.despues === undefined ? null : JSON.stringify(limpiar(ev.despues)),
      ev.resultado,
      ev.detalle === undefined ? null : JSON.stringify(limpiar(ev.detalle)),
    ],
  );
}
