/**
 * Reglas compartidas de reserva (incremento 2): tarifa vigente, reglas por paciente (PAR-05, S-83),
 * bloqueo por pago en verificación (S-32), confirmación de la cita y textos del resumen.
 * Todo se calcula en el servidor con el reloj inyectable y la hora de la sede (S-59).
 */
import { fechaSede, finVentanaConPausa, instanteSede, partesEnZona, sumarDias } from '@medireserva/dominio';
import { formatoCOP, formatoFecha, formatoHora, T } from '@medireserva/mensajes';
import { Db, q, uno } from '../infra/db';
import { parametrosVigentes } from '../infra/parametros';
import { encolar } from '../infra/trabajos';
import { uuid7 } from '../infra/util';
import { reloj } from '../infra/reloj';
import { config } from '../config';
import { programarRecordatorios } from './notificaciones';

export interface TurnoDetalle {
  id: string;
  medico_id: string;
  sede_id: string;
  especialidad_id: string;
  inicio: Date;
  fin: Date;
  estado: string;
  version: number;
  medico: string;
  especialidad: string;
  sede: string;
  direccion: string;
  zona: string;
}

export const SQL_TURNO = `SELECT t.id, t.medico_id, t.sede_id, t.especialidad_id, t.inicio, t.fin, t.estado, t.version,
  m.nombre AS medico, e.nombre AS especialidad, s.nombre AS sede, s.direccion, s.zona_iana AS zona
  FROM turno t JOIN medico m ON m.id = t.medico_id JOIN especialidad e ON e.id = t.especialidad_id JOIN sede s ON s.id = t.sede_id`;

export async function turnoDetalle(db: Db, turnoId: string, bloquear = false): Promise<TurnoDetalle | undefined> {
  if (bloquear) await db.query('SELECT 1 FROM turno WHERE id = $1 FOR UPDATE', [turnoId]);
  return uno<TurnoDetalle>(db, `${SQL_TURNO} WHERE t.id = $1`, [turnoId]);
}

/** Tarifa particular vigente en la fecha indicada (S-07: la que rige a la hora de la retención). */
export async function tarifaVigente(db: Db, especialidadId: string, sedeId: string, fecha: string): Promise<number | null> {
  const r = await uno<{ valor: number }>(
    db,
    'SELECT valor FROM tarifa WHERE especialidad_id = $1 AND sede_id = $2 AND vigente_desde <= $3 ORDER BY vigente_desde DESC LIMIT 1',
    [especialidadId, sedeId, fecha],
  );
  return r?.valor ?? null;
}

const DIAS_SEMANA = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
export function diaSemanaTexto(instante: Date, zona: string): string {
  return DIAS_SEMANA[partesEnZona(instante, zona).diaSemana];
}

/** "Dr. Andrés Núñez · Dermatología · Sede Norte, Calle 127 # 15-20 · Viernes 18/12/2026, 09:00 (hora de Bogotá) · 20 min · 85.000 COP" */
export function lineaResumen(t: TurnoDetalle, monto: number): string {
  const min = Math.round((t.fin.getTime() - t.inicio.getTime()) / 60000);
  return `${t.medico} · ${t.especialidad} · ${t.sede}, ${t.direccion} · ${diaSemanaTexto(t.inicio, t.zona)} ${formatoFecha(t.inicio, t.zona)}, ${formatoHora(t.inicio, t.zona)} (hora de ${ciudadZona(t.zona)}) · ${min} min · ${formatoCOP(monto)}`;
}

export function ciudadZona(zona: string): string {
  const ultima = (zona.split('/').pop() ?? zona).replace(/_/g, ' ');
  // Los identificadores IANA no llevan tildes: se muestran con la ortografía en español
  const ES: Record<string, string> = { Bogota: 'Bogotá', Mexico: 'México', Panama: 'Panamá', Asuncion: 'Asunción', 'Sao Paulo': 'São Paulo' };
  return ES[ultima] ?? ultima;
}

/**
 * "Cancelación gratuita hasta el 17/12/2026 a las 09:00" con PAR-10 en horas. Si el plazo ya pasó
 * (cita reservada con menos de PAR-10 de antelación), dice que no hay cancelación gratuita y qué se devuelve según PAR-11 (S-14, S-82).
 */
export function textoCancelacion(inicio: Date, par10Horas: number, zona: string, par11 = 100, ahora: Date = reloj.now()): string {
  const limite = new Date(inicio.getTime() - par10Horas * 3600_000);
  if (limite.getTime() <= ahora.getTime()) return T.cancelacionGratuitaVencida(formatoFecha(limite, zona), formatoHora(limite, zona), Math.max(0, 100 - par11));
  return T.cancelacionGratuita(formatoFecha(limite, zona), formatoHora(limite, zona));
}

/** "a***@correo.com": el correo se muestra enmascarado (no se exponen datos personales completos). */
export function enmascararCorreo(correo: string): string {
  const [u, d] = correo.split('@');
  return d ? `${u.slice(0, 1)}***@${d}` : '***';
}

/** Aviso tras confirmar o reprogramar: a qué correo se envió el detalle y, si está configurado, el enlace a la bandeja. */
export async function avisoCorreo(db: Db, usuarioId: string): Promise<{ texto: string; enlace: string | null; textoEnlace: string } | null> {
  const u = await uno<{ correo: string | null }>(db, 'SELECT correo FROM usuario WHERE id = $1', [usuarioId]);
  if (!u?.correo) return null;
  return { texto: T.detalleEnviado(enmascararCorreo(u.correo)), enlace: config.bandejaCorreoUrl || null, textoEnlace: T.abrirCorreo };
}

export type ReglaPaciente =
  | { clave: 'maximo'; n: number }
  | { clave: 'mismaHora' }
  | { clave: 'mismaEspecialidad'; especialidad: string }
  | { clave: 'suspendida'; hasta: string };

/** PAR-05 (a y b), solapamiento y suspensión por inasistencias (S-83, último día incluido). */
export async function validarPaciente(
  db: Db,
  pacienteId: string,
  t: TurnoDetalle,
  ahora: Date,
  reprogramacion?: { citaId: string },
): Promise<ReglaPaciente | null> {
  const { valores: p } = await parametrosVigentes(db);
  const activas = await q<{ inicio: Date; fin: Date; especialidad_id: string; zona: string }>(
    db,
    `SELECT tu.inicio, tu.fin, tu.especialidad_id, s.zona_iana AS zona FROM cita c JOIN turno tu ON tu.id = c.turno_id JOIN sede s ON s.id = tu.sede_id
     WHERE c.paciente_id = $1 AND c.estado IN ('Confirmada','Reprogramación requerida') AND tu.inicio > $2 AND c.id IS DISTINCT FROM $3`,
    [pacienteId, ahora, reprogramacion?.citaId ?? null],
  );
  // AC-6.3-05: al reprogramar no cuenta la propia cita, no aplica el máximo (la cita ya existe) ni la suspensión
  if (!reprogramacion && activas.length >= (p['PAR-05a'] as number)) return { clave: 'maximo', n: p['PAR-05a'] as number };
  if (activas.some((a) => a.inicio < t.fin && a.fin > t.inicio)) return { clave: 'mismaHora' };
  const dia = fechaSede(t.inicio, t.zona);
  const mismas = activas.filter((a) => a.especialidad_id === t.especialidad_id && fechaSede(a.inicio, a.zona) === dia).length;
  if (mismas >= (p['PAR-05b'] as number)) return { clave: 'mismaEspecialidad', especialidad: t.especialidad };
  if (reprogramacion) return null;
  const hoy = fechaSede(ahora, t.zona);
  const sus = await uno<{ hasta: string }>(
    db,
    'SELECT hasta FROM suspension WHERE usuario_id = $1 AND levantada_en IS NULL AND hasta >= $2 ORDER BY hasta DESC LIMIT 1',
    [pacienteId, hoy],
  );
  if (sus) {
    const [a, m, d] = sus.hasta.split('-');
    return { clave: 'suspendida', hasta: `${d}/${m}/${a}` };
  }
  return null;
}

export function mensajeRegla(r: ReglaPaciente): string {
  switch (r.clave) {
    case 'maximo':
      return T.maximoCitas(r.n);
    case 'mismaHora':
      return T.citaMismaHora;
    case 'mismaEspecialidad':
      return T.citaMismaEspecialidad(r.especialidad);
    case 'suspendida':
      return T.suspendida(r.hasta);
  }
}

/** Fin real de la ventana de verificación (PAR-08 (a) congelado, pausada por el mantenimiento, S-77). */
export function finVentana(desde: Date, ventanaMin: number, zona = 'America/Bogota'): Date {
  return finVentanaConPausa(desde, ventanaMin * 60_000, zona);
}

/** S-32: un pago En verificación dentro de su ventana impide retener. Devuelve los minutos de la ventana. */
export async function pagoEnVerificacionVigente(db: Db, pacienteId: string, ahora: Date): Promise<number | null> {
  const pagos = await q<{ verificacion_desde: Date; ventana_min: number }>(
    db,
    `SELECT verificacion_desde, ventana_min FROM pago WHERE paciente_id = $1 AND estado = 'En verificación'`,
    [pacienteId],
  );
  for (const g of pagos) if (finVentana(g.verificacion_desde, g.ventana_min).getTime() > ahora.getTime()) return g.ventana_min;
  return null;
}

/** Último día reservable (S-41): hoy + PAR-03 días calendario, completo. */
export async function ultimoDiaReservable(db: Db, ahora: Date, zona = 'America/Bogota'): Promise<string> {
  const { valores: p } = await parametrosVigentes(db);
  return sumarDias(fechaSede(ahora, zona), p['PAR-03'] as number);
}

/** Festivo o cierre de sede que cubre el turno (S-52: los bordes no se cruzan). */
export async function turnoCerrado(db: Db, t: { sede_id: string; inicio: Date; fin: Date; zona: string }): Promise<boolean> {
  const festivo = await uno(db, 'SELECT 1 FROM festivo WHERE fecha = $1', [fechaSede(t.inicio, t.zona)]);
  if (festivo) return true;
  const cierre = await uno(
    db,
    'SELECT 1 FROM cierre_sede WHERE sede_id = $1 AND eliminado_en IS NULL AND inicio < $3 AND fin > $2',
    [t.sede_id, t.inicio, t.fin],
  );
  return !!cierre;
}

/** Los 3 turnos libres más cercanos del mismo médico (HU-4.2, concurrencia). */
export async function turnosCercanos(db: Db, t: TurnoDetalle, ahora: Date): Promise<{ id: string; fecha: string; hora: string }[]> {
  const { valores: p } = await parametrosVigentes(db);
  const minimo = new Date(ahora.getTime() + (p['PAR-04'] as number) * 60_000);
  const limite = instanteSede(sumarDias(fechaSede(ahora, t.zona), (p['PAR-03'] as number) + 1), '00:00', t.zona);
  const filas = await q<{ id: string; inicio: Date; fin: Date; sede_id: string }>(
    db,
    `SELECT id, inicio, fin, sede_id FROM turno WHERE medico_id = $1 AND especialidad_id = $2 AND estado = 'Libre' AND id <> $3
       AND inicio >= $4 AND inicio < $5
     ORDER BY abs(extract(epoch FROM inicio - $6::timestamptz)), inicio LIMIT 12`,
    [t.medico_id, t.especialidad_id, t.id, minimo, limite, t.inicio],
  );
  const r: { id: string; fecha: string; hora: string }[] = [];
  for (const f of filas) {
    if (await turnoCerrado(db, { ...f, zona: t.zona })) continue;
    r.push({ id: f.id, fecha: formatoFecha(f.inicio, t.zona), hora: formatoHora(f.inicio, t.zona) });
    if (r.length === 3) break;
  }
  return r;
}

/** Código público de la cita: MR-2026-000123. */
export async function nuevoCodigo(db: Db, ahora: Date): Promise<string> {
  const r = await uno<{ n: number }>(db, `SELECT nextval('cita_codigo_seq')::int AS n`);
  return `MR-${fechaSede(ahora).slice(0, 4)}-${String(r!.n).padStart(6, '0')}`;
}

/**
 * Crea o confirma la cita de un pago aprobado (o de un copago 0) y deja el turno Ocupado.
 * Congela PAR-10, PAR-11, PAR-14, PAR-15 y PAR-16 en la cita (S-95, S-104). Idempotente por pago.
 */
export async function confirmarCita(
  c: Db,
  d: { pacienteId: string; turnoId: string; retencionId: string | null; monto: number; cobertura: string; citaId?: string | null },
  ahora: Date,
): Promise<{ id: string; codigo: string }> {
  const { valores: p } = await parametrosVigentes(c);
  await c.query(`UPDATE turno SET estado = 'Ocupado', version = version + 1 WHERE id = $1`, [d.turnoId]);
  if (d.retencionId) await c.query(`UPDATE retencion SET estado = 'confirmada', terminada_en = $2 WHERE id = $1`, [d.retencionId, ahora]);
  let id = d.citaId ?? null;
  let codigo: string;
  if (id) {
    const r = await uno<{ codigo: string }>(
      c,
      `UPDATE cita SET estado = 'Confirmada', confirmada_en = $2, actualizada_en = $2, par10 = $3, par11 = $4, par14 = $5, par15 = $6, par16 = $7
       WHERE id = $1 RETURNING codigo`,
      [id, ahora, p['PAR-10'], p['PAR-11'], p['PAR-14'], p['PAR-15'], JSON.stringify(p['PAR-16'])],
    );
    codigo = r!.codigo;
  } else {
    id = uuid7(ahora.getTime());
    codigo = await nuevoCodigo(c, ahora);
    await c.query(
      `INSERT INTO cita (id, codigo, turno_id, paciente_id, retencion_id, estado, monto, cobertura, par10, par11, par14, par15, par16, creada_en, confirmada_en, actualizada_en)
       VALUES ($1,$2,$3,$4,$5,'Confirmada',$6,$7,$8,$9,$10,$11,$12,$13,$13,$13)`,
      [id, codigo, d.turnoId, d.pacienteId, d.retencionId, d.monto, d.cobertura, p['PAR-10'], p['PAR-11'], p['PAR-14'], p['PAR-15'], JSON.stringify(p['PAR-16']), ahora],
    );
  }
  // Cobertura EPS congelada en la retención (AC-2.3-03)
  if (d.retencionId) {
    await c.query(`UPDATE cita SET eps_id = r.eps_id, autorizacion = r.autorizacion, tarifa = r.tarifa FROM retencion r WHERE cita.id = $1 AND r.id = $2`, [id, d.retencionId]);
  }
  await programarRecordatorios(c, id, ahora);
  await encolar(c, 'comprobante.enviar', { citaId: id }, { claveUnica: `comprobante:${id}` });
  await encolar(c, 'busqueda.invalidar', {});
  return { id, codigo };
}

/** Libera un turno Retenido si sigue Retenido: vuelve a Libre, o queda Bloqueado si un bloqueo activo lo cubre (S-73). */
export async function liberarTurno(c: Db, turnoId: string) {
  await c.query(
    `UPDATE turno t SET version = version + 1, estado = CASE WHEN EXISTS (
         SELECT 1 FROM bloqueo b WHERE b.medico_id = t.medico_id AND b.eliminado_en IS NULL AND (b.sede_id IS NULL OR b.sede_id = t.sede_id)
           AND b.inicio < t.fin AND b.fin > t.inicio) THEN 'Bloqueado' ELSE 'Libre' END
     WHERE t.id = $1 AND t.estado = 'Retenido'`,
    [turnoId],
  );
  await encolar(c, 'busqueda.invalidar', {});
}
