/**
 * HU-7.1 Registrar asistencia o inasistencia (RF-013, RF-006, RF-012, RF-016, RNF-001; S-24, S-46, S-54, S-64, S-80).
 * - Solo sobre citas Confirmadas, desde el inicio hasta PAR-19 [72 h] después; fuera de plazo solo el Administrador
 *   de sede (o general), con motivo. Una corrección exige motivo y queda auditada con el valor anterior y el nuevo.
 * - "Cancelar por la clínica": Administrador de sede, motivo obligatorio, cita Confirmada ya iniciada y dentro de
 *   PAR-19; devuelve el 100 % y notifica.
 * - Reporte "Citas sin registrar" a las 00:30 con las citas Confirmadas cuya hora de fin ocurrió en las 24 h previas.
 */
import { Body, Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { fechaIsoValida, fechaSede, instanteSede, sumarDias } from '@medireserva/dominio';
import { formatoFecha, formatoHora, RESULTADO, T } from '@medireserva/mensajes';
import { Db, pool, q, tx, uno } from '../infra/db';
import { reloj } from '../infra/reloj';
import { err } from '../infra/errores';
import { parametrosVigentes } from '../infra/parametros';
import { auditar } from '../infra/auditoria';
import { actor, denegar, exigirRol, SesionActiva } from '../infra/sesion';
import { esUuid, uuid7 } from '../infra/util';
import { encolar, registrarManejador } from '../infra/trabajos';
import { cancelarPorClinica } from './afectadas';
import { recalcularSuspension } from './inasistencias';

const ZONA = 'America/Bogota';
const RESULTADOS = ['Atendida', 'No asistió'] as const;

interface CitaAtencion {
  id: string;
  codigo: string;
  estado: string;
  inicio: Date;
  fin: Date;
  zona: string;
  sede_id: string;
  medico_id: string;
  paciente_id: string;
}

/** Cita visible para quien registra: el médico la suya, recepción y administración de sede las de su sede. */
async function citaDe(c: Db, s: SesionActiva, id: string, accion: string): Promise<CitaAtencion> {
  if (esUuid(id)) await c.query('SELECT 1 FROM cita WHERE id = $1 FOR UPDATE', [id]);
  const f = esUuid(id)
    ? await uno<CitaAtencion>(
        c,
        `SELECT x.id, x.codigo, x.estado, t.inicio, t.fin, s.zona_iana AS zona, t.sede_id, t.medico_id, x.paciente_id
         FROM cita x JOIN turno t ON t.id = x.turno_id JOIN sede s ON s.id = t.sede_id WHERE x.id = $1`,
        [id],
      )
    : undefined;
  const visible =
    !!f && (s.rol === 'admin_general' || (s.rol === 'medico' ? f.medico_id === s.medicoId : s.sedes.includes(f.sede_id)));
  if (!f || !visible) return denegar(s, accion, 'cita', id);
  return f;
}

const esAdmin = (s: SesionActiva) => s.rol === 'admin_sede' || s.rol === 'admin_general';

/** Genera el reporte de una sede para la corrida de las 00:30 (`momento`). */
async function generarReporte(c: Db, sedeId: string, momento: Date) {
  const desde = new Date(momento.getTime() - 24 * 3600_000);
  const citas = await q<{ id: string; codigo: string; inicio: Date; fin: Date; medico: string; paciente: string; zona: string }>(
    c,
    `SELECT x.id, x.codigo, t.inicio, t.fin, m.nombre AS medico, u.nombres || ' ' || u.apellidos AS paciente, s.zona_iana AS zona
     FROM cita x JOIN turno t ON t.id = x.turno_id JOIN medico m ON m.id = t.medico_id JOIN usuario u ON u.id = x.paciente_id JOIN sede s ON s.id = t.sede_id
     WHERE x.estado = 'Confirmada' AND t.sede_id = $1 AND t.fin > $2 AND t.fin <= $3 ORDER BY t.inicio`,
    [sedeId, desde, momento],
  );
  const filas = citas.map((x) => ({ citaId: x.id, codigo: x.codigo, fecha: formatoFecha(x.inicio, x.zona), hora: formatoHora(x.inicio, x.zona), medico: x.medico, paciente: x.paciente }));
  await c.query(`INSERT INTO reporte_sin_registrar (id, sede_id, generado_en, citas) VALUES ($1,$2,$3,$4) ON CONFLICT (sede_id, generado_en) DO NOTHING`, [
    uuid7(momento.getTime()),
    sedeId,
    momento,
    JSON.stringify(filas),
  ]);
}

/** Corrida diaria de las 00:30 (hora de Bogotá) para todas las sedes. */
registrarManejador('asistencia.reporte', async (_p, ctx) => {
  await tx(async (c) => {
    const sedes = await q<{ id: string }>(c, 'SELECT id FROM sede');
    for (const s of sedes) await generarReporte(c, s.id, ctx.ejecutarEn);
  });
  const siguiente = instanteSede(sumarDias(fechaSede(ctx.ejecutarEn, ZONA), 1), '00:30:00', ZONA);
  await encolar(pool, 'asistencia.reporte', {}, { ejecutarEn: siguiente, claveUnica: `asistencia.reporte:${siguiente.toISOString()}` });
});

@Controller()
export class AtencionController {
  /** Marca "Atendida" o "No asistió", o corrige una marca (AC-7.1-01 a 03). */
  @Post('citas/:id/asistencia')
  @HttpCode(200)
  async asistencia(@Param('id') id: string, @Body() b: { resultado?: string; motivo?: string }, @Req() req: Request) {
    const s = await exigirRol(req, ['medico', 'recepcionista', 'admin_sede', 'admin_general'], 'Registro de asistencia', 'cita', id);
    const resultado = RESULTADOS.find((x) => x === b?.resultado);
    if (!resultado) throw err.dato('Indica si el paciente fue atendido o no asistió', 'RESULTADO');
    const motivo = typeof b?.motivo === 'string' ? b.motivo.trim().slice(0, 200) : '';
    return tx(async (c) => {
      const f = await citaDe(c, s, id, 'Registro de asistencia');
      const ahora = reloj.now();
      const { valores: pv } = await parametrosVigentes(c);
      const correccion = f.estado === 'Atendida' || f.estado === 'No asistió';
      if (!correccion && f.estado !== 'Confirmada') throw err.conflicto(T.asistenciaCitaNoActiva, 'ESTADO');
      if (ahora.getTime() < f.inicio.getTime()) throw err.conflicto(T.citaNoComienza, 'NO_COMIENZA');
      if (correccion && f.estado === resultado) return { estado: f.estado, mensaje: T.asistenciaRegistrada };
      const fuera = ahora.getTime() > f.inicio.getTime() + (pv['PAR-19'] as number) * 3600_000;
      if (fuera && !esAdmin(s)) throw err.conflicto(T.plazoAsistenciaVencido, 'PLAZO_VENCIDO');
      if (correccion && !motivo) throw err.dato(T.motivoCorreccion, 'MOTIVO');
      if (fuera && !motivo) throw err.dato(T.motivoObligatorio, 'MOTIVO');
      await c.query(`UPDATE cita SET estado = $2, asistencia_en = $3, asistencia_por = $4, actualizada_en = $3, motivo_estado = $5 WHERE id = $1`, [
        id,
        resultado,
        ahora,
        s.usuarioId,
        motivo || null,
      ]);
      // HU-7.2: la suspensión se recalcula en la misma transacción (EC-V3-11), contando por la fecha de la cita
      if (resultado === 'No asistió' || f.estado === 'No asistió') await recalcularSuspension(c, f.paciente_id, ahora);
      await auditar(actor(s), {
        accion: correccion ? 'Corrección de asistencia' : 'Registro de asistencia',
        entidad: 'cita',
        entidadId: id,
        sedeId: f.sede_id,
        antes: { estado: f.estado },
        despues: { estado: resultado, motivo: motivo || null, fueraDePlazo: fuera },
        resultado: RESULTADO.exito,
      }, c);
      return { estado: resultado, mensaje: T.asistenciaRegistrada };
    });
  }

  /** "Cancelar por la clínica" una cita ya iniciada que la clínica no pudo atender (AC-7.1-05, S-54, S-80). */
  @Post('citas/:id/cancelar-clinica')
  @HttpCode(200)
  async cancelarClinica(@Param('id') id: string, @Body() b: { motivo?: string }, @Req() req: Request) {
    const s = await exigirRol(req, ['admin_sede', 'admin_general'], 'Cancelación por la clínica', 'cita', id);
    const motivo = typeof b?.motivo === 'string' ? b.motivo.trim().slice(0, 200) : '';
    if (!motivo) throw err.dato(T.motivoObligatorio, 'MOTIVO');
    return tx(async (c) => {
      const f = await citaDe(c, s, id, 'Cancelación por la clínica');
      const ahora = reloj.now();
      const { valores: pv } = await parametrosVigentes(c);
      if (f.estado === 'Atendida' || f.estado === 'No asistió') throw err.conflicto(T.cancelarClinicaAsistencia, 'CON_ASISTENCIA');
      if (f.estado.startsWith('Cancelada')) throw err.conflicto(T.citaYaCancelada, 'YA_CANCELADA');
      if (f.estado !== 'Confirmada') throw err.conflicto(T.conflicto, 'ESTADO');
      if (ahora.getTime() < f.inicio.getTime()) throw err.conflicto(T.citaNoComienza, 'NO_COMIENZA');
      if (ahora.getTime() > f.inicio.getTime() + (pv['PAR-19'] as number) * 3600_000) throw err.conflicto(T.cancelarClinicaPlazo, 'PLAZO_VENCIDO');
      const r = await cancelarPorClinica(c, id, ahora, { motivo, alerta: false });
      await auditar(actor(s), {
        accion: 'Cancelación por la clínica',
        entidad: 'cita',
        entidadId: id,
        sedeId: f.sede_id,
        antes: { estado: f.estado },
        despues: { estado: 'Cancelada por la clínica', motivo, reembolso: r.reembolso },
        resultado: RESULTADO.exito,
      }, c);
      return { estado: 'Cancelada por la clínica', reembolso: r.reembolso };
    });
  }

  /** Reporte "Citas sin registrar" de una sede generado en la fecha indicada (corrida de las 00:30). */
  @Get('reportes/sin-registrar')
  async reporte(@Query('sedeId') sedeId: string, @Query('fecha') fecha: string, @Req() req: Request) {
    const s = await exigirRol(req, ['recepcionista', 'admin_sede', 'admin_general'], 'Consulta de citas sin registrar', 'sede', sedeId);
    if (!esUuid(sedeId)) throw err.dato('Selecciona la sede', 'SEDE');
    if (s.rol !== 'admin_general' && !s.sedes.includes(sedeId)) return denegar(s, 'Consulta de citas sin registrar', 'sede', sedeId);
    const dia = fechaIsoValida(fecha) ? fecha : fechaSede(reloj.now(), ZONA);
    const r = await uno<{ generado_en: Date; citas: unknown[] }>(
      pool,
      `SELECT generado_en, citas FROM reporte_sin_registrar WHERE sede_id = $1 AND generado_en >= $2 AND generado_en < $3 ORDER BY generado_en DESC LIMIT 1`,
      [sedeId, instanteSede(dia, '00:00', ZONA), instanteSede(sumarDias(dia, 1), '00:00', ZONA)],
    );
    return { fecha: dia, generadoEn: r?.generado_en ?? null, citas: r?.citas ?? [] };
  }
}
