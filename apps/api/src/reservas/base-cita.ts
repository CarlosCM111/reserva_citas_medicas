/** Vista de una cita para cancelar, reprogramar o afectar (HU-3.3, HU-6.2, HU-6.3, HU-7.1). */
import { formatoFecha, formatoHora } from '@medireserva/mensajes';
import { Db, uno } from '../infra/db';
import { encolar } from '../infra/trabajos';
import { uuid7 } from '../infra/util';
import { diaSemanaTexto } from './nucleo';

export interface CitaCambio {
  id: string;
  codigo: string;
  estado: string;
  monto: number;
  cobertura: string;
  plazo_respuesta: Date | null;
  motivo_estado: string | null;
  par10: number | null;
  par11: number | null;
  par14: number | null;
  par15: number | null;
  reprogramaciones: number;
  paciente_id: string;
  turno_id: string;
  eps_id: string | null;
  autorizacion: string | null;
  eps: string | null;
  inicio: Date;
  fin: Date;
  zona: string;
  sede_id: string;
  especialidad_id: string;
  especialidad: string;
  medico: string;
  sede: string;
  direccion: string;
}

export const SQL_CITA = `SELECT c.id, c.codigo, c.estado, c.monto, c.cobertura, c.plazo_respuesta, c.motivo_estado, c.par10, c.par11, c.par14, c.par15, c.reprogramaciones, c.paciente_id, c.turno_id,
    c.eps_id, c.autorizacion, ep.nombre AS eps, t.inicio, t.fin, s.zona_iana AS zona, t.sede_id, t.especialidad_id, e.nombre AS especialidad,
    m.nombre AS medico, s.nombre AS sede, s.direccion
  FROM cita c JOIN turno t ON t.id = c.turno_id JOIN sede s ON s.id = t.sede_id JOIN especialidad e ON e.id = t.especialidad_id
  JOIN medico m ON m.id = t.medico_id LEFT JOIN eps ep ON ep.id = c.eps_id WHERE c.id = $1`;

export async function pagoAprobado(c: Db, citaId: string) {
  return uno<{ id: string; paciente_id: string; monto: number; estado: string; ultimos4: string | null }>(
    c,
    `SELECT id, paciente_id, monto, estado, ultimos4 FROM pago WHERE cita_id = $1 AND estado = 'Aprobado' ORDER BY creado_en DESC LIMIT 1`,
    [citaId],
  );
}

export function cuando(f: { inicio: Date; zona: string }) {
  return `${diaSemanaTexto(f.inicio, f.zona)} ${formatoFecha(f.inicio, f.zona)} a las ${formatoHora(f.inicio, f.zona)}`;
}

/** Anulación del uso de la autorización EPS con reintentos PAR-25 (AC-6.2-09, S-76). */
export async function anularAutorizacionEps(c: Db, f: { id: string; eps_id: string | null; autorizacion: string | null }, ahora: Date) {
  if (!f.autorizacion || !f.eps_id) return;
  const aid = uuid7(ahora.getTime());
  await c.query(
    `INSERT INTO anulacion_eps (id, cita_id, eps_id, autorizacion, estado, creado_en) VALUES ($1,$2,$3,$4,'pendiente',$5) ON CONFLICT (cita_id) DO NOTHING`,
    [aid, f.id, f.eps_id, f.autorizacion, ahora],
  );
  await encolar(c, 'eps.anular', { id: aid }, { ejecutarEn: ahora, claveUnica: `eps.anular:${aid}:0` });
}

/** Devuelve a Libre un turno (Retenido u Ocupado), o lo deja Bloqueado si un bloqueo activo lo cubre (HU-3.2). */
export async function soltarTurno(c: Db, turnoId: string, desde: string[] = ['Retenido', 'Ocupado']) {
  await c.query(
    `UPDATE turno t SET version = version + 1, estado = CASE WHEN EXISTS (
         SELECT 1 FROM bloqueo b WHERE b.medico_id = t.medico_id AND b.eliminado_en IS NULL AND (b.sede_id IS NULL OR b.sede_id = t.sede_id)
           AND b.inicio < t.fin AND b.fin > t.inicio) THEN 'Bloqueado' ELSE 'Libre' END
     WHERE t.id = $1 AND t.estado = ANY($2::text[])`,
    [turnoId, desde],
  );
  await encolar(c, 'busqueda.invalidar', {});
}
