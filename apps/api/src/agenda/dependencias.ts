/**
 * Puerto de dependencias de reservas (T-1.8): citas futuras y reservas en curso de un médico,
 * una sede o una especialidad. El incremento 1 lo deja listo; las tablas de citas, retenciones
 * y pagos llegan en el incremento 2, y mientras no existan las consultas devuelven 0.
 */
import { finVentanaConPausa } from '@medireserva/dominio';
import { formatoHoraSegundos } from '@medireserva/mensajes';
import { Db, q, uno } from '../infra/db';

async function existe(db: Db, tabla: string): Promise<boolean> {
  const r = await uno<{ t: string | null }>(db, 'SELECT to_regclass($1)::text AS t', [`public.${tabla}`]);
  return !!r?.t;
}

export type Ambito = { medicoId?: string; sedeId?: string; especialidadId?: string };

function filtro(a: Ambito, alias = 't'): [string, unknown[]] {
  const c: string[] = [];
  const p: unknown[] = [];
  if (a.medicoId) {
    p.push(a.medicoId);
    c.push(`${alias}.medico_id = $${p.length + 1}`);
  }
  if (a.sedeId) {
    p.push(a.sedeId);
    c.push(`${alias}.sede_id = $${p.length + 1}`);
  }
  if (a.especialidadId) {
    p.push(a.especialidadId);
    c.push(`${alias}.especialidad_id = $${p.length + 1}`);
  }
  return [c.length ? ' AND ' + c.join(' AND ') : '', p];
}

/** Citas futuras activas (Confirmada o Reprogramación requerida) en el ámbito. */
export async function citasFuturas(db: Db, a: Ambito, ahora: Date): Promise<number> {
  if (!(await existe(db, 'cita'))) return 0;
  const [f, p] = filtro(a);
  const r = await uno<{ n: number }>(
    db,
    `SELECT count(*)::int AS n FROM cita ci JOIN turno t ON t.id = ci.turno_id
     WHERE ci.estado IN ('Confirmada','Reprogramación requerida') AND t.inicio > $1 ${f}`,
    [ahora, ...p],
  );
  return r?.n ?? 0;
}

/**
 * Reservas en curso (S-91, S-113): retenciones activas (fin = vence + PAR-31 + PAR-07 congelados)
 * y pagos en verificación (fin real de su ventana contando la pausa del mantenimiento).
 */
export async function reservasEnCurso(db: Db, a: Ambito, ahora: Date, zona: string): Promise<{ n: number; hora: string | null }> {
  if (!(await existe(db, 'retencion'))) return { n: 0, hora: null };
  const [f, p] = filtro(a);
  const ret = await q<{ vence_base: Date; par31: number; par07: number }>(
    db,
    `SELECT r.vence_base, r.par31, r.par07 FROM retencion r JOIN turno t ON t.id = r.turno_id
     WHERE r.estado = 'activa' AND r.vence_base > $1 ${f}`,
    [ahora, ...p],
  );
  const pag = await q<{ verificacion_desde: Date; ventana_min: number }>(
    db,
    `SELECT pg.verificacion_desde, pg.ventana_min FROM pago pg JOIN turno t ON t.id = pg.turno_id
     WHERE pg.estado = 'En verificación' AND pg.verificacion_desde <= $1 ${f}`,
    [ahora, ...p],
  );
  const fines: number[] = [];
  for (const r of ret) fines.push(r.vence_base.getTime() + r.par31 * 60_000 + r.par07 * 1000);
  for (const g of pag) {
    const fin = finVentanaConPausa(g.verificacion_desde, g.ventana_min * 60_000, zona).getTime();
    if (fin > ahora.getTime()) fines.push(fin);
  }
  if (!fines.length) return { n: 0, hora: null };
  return { n: fines.length, hora: formatoHoraSegundos(new Date(Math.max(...fines)), zona) };
}
