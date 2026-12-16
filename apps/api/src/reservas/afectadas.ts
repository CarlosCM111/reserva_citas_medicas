/**
 * HU-3.3 Citas afectadas por un bloqueo, cierre o festivo de la clínica (RF-012, RF-004, RF-005, RF-010, RF-016;
 * S-20, S-37, S-43, S-54, S-60, S-73, S-74, S-75, S-76, S-103).
 *
 * - Antes de guardar, el autor ve el impacto y confirma (AC-3.3-01).
 * - Una cita que empieza dentro de U = PAR-17 (b) + PAR-33 se cancela de inmediato con devolución total y alerta;
 *   las demás pasan a "Reprogramación requerida" con plazo min(ahora + PAR-17 (a), inicio − PAR-17 (b)).
 * - Las citas ya iniciadas no se modifican; las retenciones del rango ya no admiten pagos nuevos (S-73) y un pago
 *   en vuelo aprobado después se trata como cita afectada, midiendo el umbral al aprobarse (S-103).
 */
import { Controller, Get, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { enMantenimiento, fechaSede, instanteSede } from '@medireserva/dominio';
import { formatoFecha, formatoHora, T } from '@medireserva/mensajes';
import { Db, pool, q, tx, uno } from '../infra/db';
import { parametrosVigentes } from '../infra/parametros';
import { exigirRol } from '../infra/sesion';
import { esUuid } from '../infra/util';
import { encolar, registrarManejador } from '../infra/trabajos';
import { anularAutorizacionEps, CitaCambio, cuando, pagoAprobado, soltarTurno, SQL_CITA } from './base-cita';
import { iniciarReembolso } from './reembolsos';
import { anularRecordatorios, notificar } from './notificaciones';

export interface RangoAfectado {
  sedeId?: string | null;
  medicoId?: string | null;
  inicio: Date;
  fin: Date;
}
interface CitaEnRango {
  id: string;
  inicio: Date;
  turno_id: string;
  sede_id: string;
}
export interface Impacto {
  reprogramar: CitaEnRango[];
  inmediatas: CitaEnRango[];
  iniciadas: CitaEnRango[];
  retenidas: { id: string; turno_id: string }[];
  avisos: string[];
  requiereConfirmar: boolean;
}

type Pv = Record<string, unknown>;

/** U = PAR-17 (b) + PAR-33 (S-103), en milisegundos y en texto ("3 horas", "1 h 30 min"). */
export function umbralCancelacion(pv: Pv): { ms: number; texto: string } {
  const min = (pv['PAR-17b'] as number) * 60 + (pv['PAR-33'] as number);
  const texto = min % 60 === 0 ? `${min / 60} ${min === 60 ? 'hora' : 'horas'}` : `${Math.floor(min / 60)} h ${min % 60} min`;
  return { ms: min * 60_000, texto };
}

/** Plazo de respuesta: 72 h o 2 h antes del turno, lo que ocurra primero (S-37, S-74). */
export function plazoRespuesta(inicio: Date, ahora: Date, pv: Pv): Date {
  const base = ahora.getTime() + (pv['PAR-17a'] as number) * 3600_000;
  const corte = inicio.getTime() - (pv['PAR-17b'] as number) * 3600_000;
  return new Date(Math.min(base, corte));
}

const textoPlazo = (d: Date, zona: string) => `${formatoFecha(d, zona)} ${formatoHora(d, zona)}`;

/** Impacto de un bloqueo, cierre o festivo sobre las citas Confirmadas y las retenciones del rango. */
export async function evaluarImpacto(c: Db, f: RangoAfectado, ahora: Date, origen: 'bloqueo' | 'cierre' | 'festivo'): Promise<Impacto> {
  const { valores: pv } = await parametrosVigentes(c);
  const citas = await q<CitaEnRango>(
    c,
    `SELECT x.id, t.inicio, t.id AS turno_id, t.sede_id FROM cita x JOIN turno t ON t.id = x.turno_id
     WHERE x.estado = 'Confirmada' AND ($1::uuid IS NULL OR t.sede_id = $1) AND ($2::uuid IS NULL OR t.medico_id = $2)
       AND t.inicio < $4 AND t.fin > $3
     ORDER BY t.inicio FOR UPDATE OF x`,
    [f.sedeId ?? null, f.medicoId ?? null, f.inicio, f.fin],
  );
  const retenidas = await q<{ id: string; turno_id: string }>(
    c,
    `SELECT r.id, r.turno_id FROM retencion r JOIN turno t ON t.id = r.turno_id
     WHERE r.estado = 'activa' AND r.bloqueada_en IS NULL AND ($1::uuid IS NULL OR t.sede_id = $1) AND ($2::uuid IS NULL OR t.medico_id = $2)
       AND t.inicio < $4 AND t.fin > $3 AND t.inicio > $5
     FOR UPDATE OF r`,
    [f.sedeId ?? null, f.medicoId ?? null, f.inicio, f.fin, ahora],
  );
  const u = umbralCancelacion(pv);
  const imp: Impacto = { reprogramar: [], inmediatas: [], iniciadas: [], retenidas, avisos: [], requiereConfirmar: false };
  for (const x of citas) {
    const falta = x.inicio.getTime() - ahora.getTime();
    if (falta <= 0) imp.iniciadas.push(x);
    else if (falta < u.ms) imp.inmediatas.push(x);
    else imp.reprogramar.push(x);
  }
  const n = imp.reprogramar.length + imp.inmediatas.length;
  if (n) imp.avisos.push(T.impactoAfecta(origen, n));
  if (imp.inmediatas.length) imp.avisos.push(T.impactoInmediatas(imp.inmediatas.length, u.texto));
  if (imp.iniciadas.length) imp.avisos.push(T.impactoIniciadas(imp.iniciadas.length));
  if (retenidas.length) imp.avisos.push(T.impactoRetenidas(retenidas.length));
  imp.requiereConfirmar = n + retenidas.length > 0;
  return imp;
}

/** Aplica el impacto confirmado: Reprogramación requerida, cancelaciones inmediatas, retenciones y alertas. */
export async function aplicarImpacto(c: Db, imp: Impacto, ahora: Date, d: { origen: string; referencia: string }) {
  for (const x of imp.reprogramar) await pasarAReprogramacion(c, x.id, ahora);
  for (const x of imp.inmediatas) await cancelarPorClinica(c, x.id, ahora, { motivo: `Afectada por ${d.origen}`, alerta: true });
  for (const x of [...imp.reprogramar, ...imp.inmediatas]) await soltarTurno(c, x.turno_id, ['Ocupado']);
  for (const r of imp.retenidas) await c.query('UPDATE retencion SET bloqueada_en = $2 WHERE id = $1', [r.id, ahora]);
  // Alerta al Administrador de sede con el número de citas afectadas (AC-3.3-01)
  const porSede = new Map<string, number>();
  for (const x of [...imp.reprogramar, ...imp.inmediatas]) porSede.set(x.sede_id, (porSede.get(x.sede_id) ?? 0) + 1);
  for (const [sede, n] of porSede) {
    await c.query(`INSERT INTO alerta (tipo, clave, detalle, creada_en, sede_id) VALUES ('citas_afectadas', $1, $2, $3, $4) ON CONFLICT DO NOTHING`, [
      `${d.referencia}:${sede}`,
      JSON.stringify({ texto: T.alertaAdminAfectadas(n, d.origen), citas: n }),
      ahora,
      sede,
    ]);
  }
}

async function cita(c: Db, id: string): Promise<CitaCambio> {
  return (await uno<CitaCambio>(c, SQL_CITA, [id]))!;
}

/** Alerta para que recepción de la sede llame al paciente (S-74). */
async function alertaRecepcion(c: Db, f: CitaCambio, motivo: string, momento: Date, texto: (nombre: string, cuando: string) => string) {
  const u = await uno<{ nombres: string; celular_e164: string | null }>(c, 'SELECT nombres, celular_e164 FROM usuario WHERE id = $1', [f.paciente_id]);
  const nombre = (u?.nombres ?? '').split(' ')[0];
  await c.query(`INSERT INTO alerta (tipo, clave, detalle, creada_en, sede_id) VALUES ('llamar_paciente', $1, $2, $3, $4) ON CONFLICT DO NOTHING`, [
    `${f.id}:${motivo}`,
    JSON.stringify({ texto: texto(nombre, textoPlazo(f.inicio, f.zona)), citaId: f.id, usuarioId: f.paciente_id, celular: u?.celular_e164 ?? null, motivo }),
    momento,
    f.sede_id,
  ]);
}

/** Cita Confirmada → "Reprogramación requerida" con plazo, aviso por todos los canales y alerta a recepción. */
export async function pasarAReprogramacion(c: Db, citaId: string, ahora: Date): Promise<{ plazo: Date; texto: string }> {
  const { valores: pv } = await parametrosVigentes(c);
  const f = await cita(c, citaId);
  const plazo = plazoRespuesta(f.inicio, ahora, pv);
  await c.query(
    `UPDATE cita SET estado = 'Reprogramación requerida', plazo_respuesta = $2, afectada_en = $3, actualizada_en = $3, motivo_estado = 'Afectada por la clínica' WHERE id = $1`,
    [citaId, plazo, ahora],
  );
  await anularRecordatorios(c, citaId, 'anulado: cita afectada por la clínica');
  const plazoTxt = textoPlazo(plazo, f.zona);
  const texto = T.citaAfectada(cuando(f), plazoTxt);
  await notificar(c, { usuarioId: f.paciente_id, citaId, evento: 'cita_afectada', asunto: T.asuntoAfectada, texto, deClinica: true, momento: ahora });
  await alertaRecepcion(c, f, 'afectada', ahora, (n, w) => T.llamarAfectada(n, w, plazoTxt));
  // S-49: si el vencimiento cae en la ventana de mantenimiento, se ejecuta a las 04:00 con el mismo resultado
  const ejecutar = enMantenimiento(plazo, f.zona) ? instanteSede(fechaSede(plazo, f.zona), '04:00:00', f.zona) : plazo;
  await encolar(c, 'afectada.vencer', { citaId }, { ejecutarEn: ejecutar, claveUnica: `afectada.vencer:${citaId}:${plazo.toISOString()}` });
  return { plazo, texto };
}

/**
 * "Cancelada por la clínica" con devolución del 100 % del valor pagado (sin registro si el copago fue 0), anulación
 * de la autorización EPS, aviso por todos los canales y, si se pide, alerta para llamar al paciente.
 */
export async function cancelarPorClinica(
  c: Db,
  citaId: string,
  ahora: Date,
  d: { motivo: string; alerta: boolean; texto?: string },
): Promise<{ reembolso: number }> {
  const f = await cita(c, citaId);
  const pago = await pagoAprobado(c, citaId);
  const reembolso = pago ? Math.min(pago.monto, f.monto || pago.monto) : 0;
  await c.query(`UPDATE cita SET estado = 'Cancelada por la clínica', cancelada_en = $2, actualizada_en = $2, motivo_estado = $3 WHERE id = $1`, [citaId, ahora, d.motivo]);
  await soltarTurno(c, f.turno_id, ['Ocupado']);
  await anularRecordatorios(c, citaId, T.descartadoCancelada);
  const texto = d.texto ?? T.canceladaPorClinica(cuando(f), reembolso > 0);
  // Misma clave que la cancelación del paciente: nunca hay dos reembolsos de una cita (EC-V2-12)
  if (pago && reembolso > 0) await iniciarReembolso(c, pago, 'cancelacion', reembolso, texto, ahora);
  await anularAutorizacionEps(c, f, ahora);
  await notificar(c, { usuarioId: f.paciente_id, citaId, evento: 'cancelacion_clinica', asunto: T.asuntoCanceladaClinica, texto, deClinica: true, momento: ahora });
  if (d.alerta) await alertaRecepcion(c, f, 'cancelada', ahora, T.llamarCancelada);
  return { reembolso };
}

/** Pago en vuelo aprobado sobre un turno que la clínica bloqueó mientras se pagaba (S-73, S-103). */
export async function afectarPagoEnVuelo(c: Db, citaId: string, momento: Date): Promise<string> {
  const { valores: pv } = await parametrosVigentes(c);
  const f = await cita(c, citaId);
  if (f.inicio.getTime() - momento.getTime() < umbralCancelacion(pv).ms) {
    await cancelarPorClinica(c, citaId, momento, { motivo: 'Horario cancelado durante el pago', alerta: true, texto: T.canceladaMientrasPagabas });
    return T.canceladaMientrasPagabas;
  }
  const r = await pasarAReprogramacion(c, citaId, momento);
  await soltarTurno(c, f.turno_id, ['Ocupado']);
  return r.texto;
}

/** Vencimiento del plazo de respuesta sin elección: cancelación con devolución total (AC-3.3-03, S-60). */
registrarManejador('afectada.vencer', async ({ citaId }: { citaId: string }, ctx) => {
  await tx(async (c) => {
    const x = await uno<{ estado: string; plazo_respuesta: Date | null }>(c, 'SELECT estado, plazo_respuesta FROM cita WHERE id = $1 FOR UPDATE', [citaId]);
    if (!x || x.estado !== 'Reprogramación requerida' || !x.plazo_respuesta || x.plazo_respuesta.getTime() > ctx.ejecutarEn.getTime()) return;
    await cancelarPorClinica(c, citaId, ctx.ejecutarEn, { motivo: 'Plazo vencido', alerta: false, texto: T.plazoEleccionTermino });
  });
});

@Controller()
export class AfectadasController {
  /** Alertas operativas de la sede: llamadas a pacientes y citas afectadas (recepción y administración). */
  @Get('alertas')
  async alertas(@Query('tipo') tipo: string, @Query('sedeId') sedeId: string, @Req() req: Request) {
    const s = await exigirRol(req, ['recepcionista', 'admin_sede', 'admin_general'], 'Consulta de alertas');
    const filas = await q<{ id: number; tipo: string; detalle: any; creada_en: Date; sede_id: string | null }>(
      pool,
      `SELECT id, tipo, detalle, creada_en, sede_id FROM alerta WHERE ($1::text IS NULL OR tipo = $1) AND ($2::uuid IS NULL OR sede_id = $2) ORDER BY creada_en, id`,
      [tipo || null, esUuid(sedeId) ? sedeId : null],
    );
    const visibles = s.rol === 'admin_general' ? filas : filas.filter((f) => f.sede_id && s.sedes.includes(f.sede_id));
    return { alertas: visibles.map((f) => ({ id: f.id, tipo: f.tipo, texto: f.detalle?.texto ?? null, sedeId: f.sede_id, creadaEn: f.creada_en, detalle: f.detalle })) };
  }
}
