/**
 * HU-7.2 Política de inasistencias (RF-013, RF-009; S-25, S-46, S-75, S-83, PAR-21).
 *
 * - Con PAR-21 (umbral) inasistencias cuya fecha de cita cae en PAR-21 (ventana) días se suspende la reserva en línea
 *   desde el día siguiente a la cita de la última inasistencia y por PAR-21 (suspensión) días; "hasta" es inclusive.
 * - Una nueva inasistencia durante la suspensión la extiende hasta su fecha + PAR-21 (suspensión) días.
 * - Se cuenta por la fecha de la cita, no por la del registro; una suspensión que ya habría terminado no se aplica.
 * - Corregir a "Atendida" recalcula en la misma transacción y, si baja del umbral, levanta la suspensión.
 * - Solo el Administrador general levanta manualmente, con motivo. PAR-21 (umbral) = 0 desactiva la política.
 */
import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { fechaSede, sumarDias } from '@medireserva/dominio';
import { RESULTADO, T } from '@medireserva/mensajes';
import { Db, pool, q, tx, uno } from '../infra/db';
import { reloj } from '../infra/reloj';
import { err } from '../infra/errores';
import { parametrosVigentes } from '../infra/parametros';
import { auditar } from '../infra/auditoria';
import { actor, exigirRol } from '../infra/sesion';
import { esUuid, uuid7 } from '../infra/util';
import { notificar } from './notificaciones';

const MOTIVO = 'Inasistencias';
const dias = (a: string, b: string) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);
export const fechaTexto = (iso: string) => iso.split('-').reverse().join('/');

/** Último día de suspensión que resulta de las inasistencias (fechas de cita), o null si no hay. */
export function calcularSuspension(fechas: string[], umbral: number, ventana: number, duracion: number): string | null {
  if (!umbral) return null;
  const orden = [...fechas].sort();
  let hasta: string | null = null;
  for (let i = 0; i < orden.length; i++) {
    const f = orden[i];
    const enVentana = orden.slice(0, i + 1).filter((x) => dias(f, x) <= ventana).length;
    const durante = hasta !== null && f <= hasta;
    if (enVentana >= umbral || durante) {
      const fin = sumarDias(f, duracion);
      if (hasta === null || fin > hasta) hasta = fin;
    }
  }
  return hasta;
}

/** Recalcula la suspensión del paciente dentro de la transacción del registro o la corrección de asistencia. */
export async function recalcularSuspension(c: Db, pacienteId: string, ahora: Date): Promise<void> {
  const { valores: pv } = await parametrosVigentes(c);
  await c.query('SELECT 1 FROM usuario WHERE id = $1 FOR UPDATE', [pacienteId]);
  const filas = await q<{ inicio: Date; zona: string }>(
    c,
    `SELECT t.inicio, s.zona_iana AS zona FROM cita x JOIN turno t ON t.id = x.turno_id JOIN sede s ON s.id = t.sede_id
     WHERE x.paciente_id = $1 AND x.estado = 'No asistió'`,
    [pacienteId],
  );
  const hoy = fechaSede(ahora, 'America/Bogota');
  let hasta = calcularSuspension(
    filas.map((f) => fechaSede(f.inicio, f.zona)),
    pv['PAR-21umbral'] as number,
    pv['PAR-21ventana'] as number,
    pv['PAR-21suspension'] as number,
  );
  if (hasta !== null && hasta < hoy) hasta = null; // ALT-V2-11: ya habría terminado
  const activa = await uno<{ id: string; hasta: string }>(
    c,
    `SELECT id, hasta FROM suspension WHERE usuario_id = $1 AND motivo = $2 AND levantada_en IS NULL ORDER BY hasta DESC LIMIT 1`,
    [pacienteId, MOTIVO],
  );
  const aviso = (texto: string, asunto: string = T.asuntoSuspension) =>
    notificar(c, { usuarioId: pacienteId, evento: 'suspension', asunto, texto, deClinica: true, momento: ahora });
  if (!activa) {
    if (hasta === null) return;
    // Un levantamiento manual vale para las inasistencias que ya conocía (no se vuelve a suspender por las mismas)
    const levantada = await uno(c, `SELECT 1 FROM suspension WHERE usuario_id = $1 AND motivo = $2 AND levantada_por IS NOT NULL AND hasta >= $3`, [
      pacienteId,
      MOTIVO,
      hasta,
    ]);
    if (levantada) return;
    await c.query('INSERT INTO suspension (id, usuario_id, hasta, motivo, creado_en) VALUES ($1,$2,$3,$4,$5)', [uuid7(ahora.getTime()), pacienteId, hasta, MOTIVO, ahora]);
    await auditar({ usuarioId: null, rol: 'sistema' }, { accion: 'Suspensión por inasistencias', entidad: 'usuario', entidadId: pacienteId, despues: { hasta }, resultado: RESULTADO.exito }, c);
    await aviso(T.suspensionAviso(fechaTexto(hasta)));
    return;
  }
  if (hasta === activa.hasta) return;
  if (hasta === null) {
    await c.query(`UPDATE suspension SET levantada_en = $2, motivo_levantamiento = 'Corrección de asistencia' WHERE id = $1`, [activa.id, ahora]);
    await auditar({ usuarioId: null, rol: 'sistema' }, { accion: 'Suspensión levantada', entidad: 'usuario', entidadId: pacienteId, antes: { hasta: activa.hasta }, detalle: { motivo: 'Corrección de asistencia' }, resultado: RESULTADO.exito }, c);
    await aviso(T.suspensionLevantada, T.suspensionLevantada);
    return;
  }
  await c.query('UPDATE suspension SET hasta = $2 WHERE id = $1', [activa.id, hasta]);
  await auditar({ usuarioId: null, rol: 'sistema' }, { accion: 'Suspensión actualizada', entidad: 'usuario', entidadId: pacienteId, antes: { hasta: activa.hasta }, despues: { hasta }, resultado: RESULTADO.exito }, c);
  if (hasta > activa.hasta) await aviso(T.suspensionExtendida(fechaTexto(hasta)));
}

/** Suspensión vigente del paciente (para "Mi cuenta" y la administración). */
export async function suspensionVigente(db: Db, usuarioId: string, ahora: Date): Promise<string | null> {
  const r = await uno<{ hasta: string }>(
    db,
    'SELECT hasta FROM suspension WHERE usuario_id = $1 AND levantada_en IS NULL AND hasta >= $2 ORDER BY hasta DESC LIMIT 1',
    [usuarioId, fechaSede(ahora, 'America/Bogota')],
  );
  return r?.hasta ?? null;
}

@Controller()
export class InasistenciasController {
  /** Suspensiones vigentes (Administrador general y de sede, solo lectura para este último). */
  @Get('admin/suspensiones')
  async listar(@Req() req: Request) {
    await exigirRol(req, ['admin_sede', 'admin_general'], 'Consulta de suspensiones');
    const filas = await q<{ usuario_id: string; nombre: string; correo: string; hasta: string }>(
      pool,
      `SELECT s.usuario_id, u.nombres || ' ' || u.apellidos AS nombre, u.correo, s.hasta FROM suspension s JOIN usuario u ON u.id = s.usuario_id
       WHERE s.levantada_en IS NULL AND s.hasta >= $1 ORDER BY s.hasta`,
      [fechaSede(reloj.now(), 'America/Bogota')],
    );
    return { suspensiones: filas.map((f) => ({ usuarioId: f.usuario_id, nombre: f.nombre, correo: f.correo, hasta: fechaTexto(f.hasta) })) };
  }

  /** Levantamiento manual: solo el Administrador general, con motivo (H-V3-21). */
  @Post('admin/suspensiones/:usuarioId/levantar')
  @HttpCode(200)
  async levantar(@Param('usuarioId') usuarioId: string, @Body() b: { motivo?: string }, @Req() req: Request) {
    const s = await exigirRol(req, ['admin_general'], 'Levantamiento de suspensión', 'usuario', usuarioId);
    const motivo = typeof b?.motivo === 'string' ? b.motivo.trim().slice(0, 200) : '';
    if (!motivo) throw err.dato(T.motivoObligatorio, 'MOTIVO');
    if (!esUuid(usuarioId)) throw err.dato(T.sinSuspension, 'SIN_SUSPENSION');
    return tx(async (c) => {
      const ahora = reloj.now();
      const r = await q<{ id: string; hasta: string }>(
        c,
        `UPDATE suspension SET levantada_en = $2, levantada_por = $3, motivo_levantamiento = $4
         WHERE usuario_id = $1 AND levantada_en IS NULL AND hasta >= $5 RETURNING id, hasta`,
        [usuarioId, ahora, s.usuarioId, motivo, fechaSede(ahora, 'America/Bogota')],
      );
      if (!r.length) throw err.conflicto(T.sinSuspension, 'SIN_SUSPENSION');
      await auditar(actor(s), { accion: 'Levantamiento de suspensión', entidad: 'usuario', entidadId: usuarioId, antes: { hasta: r[0].hasta }, detalle: { motivo }, resultado: RESULTADO.exito }, c);
      await notificar(c, { usuarioId, evento: 'suspension', asunto: T.suspensionLevantada, texto: T.suspensionLevantada, deClinica: true, momento: ahora });
      return { mensaje: T.suspensionLevantada };
    });
  }
}
