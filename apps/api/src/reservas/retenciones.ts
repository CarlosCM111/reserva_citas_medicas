/**
 * HU-4.2 Seleccionar y retener un turno · HU-5.1 Resumen de la cita (RF-002, RNF-001, S-31, S-32, S-59, S-67, S-68, S-83, S-88).
 * La retención es atómica: el turno se bloquea con FOR UPDATE y hay índices únicos por turno y por paciente.
 */
import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { fechaSede } from '@medireserva/dominio';
import { formatoFecha, formatoHora, RESULTADO, T } from '@medireserva/mensajes';
import { Db, tx, uno } from '../infra/db';
import { reloj } from '../infra/reloj';
import { err } from '../infra/errores';
import { parametrosVigentes } from '../infra/parametros';
import { auditar } from '../infra/auditoria';
import { actor, denegar, exigirRol, SesionActiva } from '../infra/sesion';
import { esUuid, uuid7 } from '../infra/util';
import { encolar, registrarManejador } from '../infra/trabajos';
import { breaker } from '../infra/redis';
import { infoEps } from './cobertura';
import {
  TurnoDetalle,
  liberarTurno,
  lineaResumen,
  mensajeRegla,
  pagoEnVerificacionVigente,
  textoCancelacion,
  avisoCorreo,
  tarifaVigente,
  turnoCerrado,
  turnoDetalle,
  turnosCercanos,
  ultimoDiaReservable,
  validarPaciente,
} from './nucleo';

export interface Retencion {
  id: string;
  turno_id: string;
  paciente_id: string;
  estado: string;
  creada_en: Date;
  vence_base: Date;
  par01: number;
  par07: number;
  par09: number;
  par31: number;
  monto: number;
  cobertura: string;
  tarifa: number | null;
  eps_id: string | null;
  autorizacion: string | null;
  eps_sin_respuesta: number;
  eps_mensaje: string | null;
  reprograma_cita_id: string | null;
  bloqueada_en: Date | null;
  intentos_fallidos: number;
  mensaje: string | null;
  terminada_en: Date | null;
}

const EN_VUELO = `('Pendiente','En autenticación')`;

/** Pago en vuelo de la retención (Pendiente o En autenticación). */
export async function pagoEnVuelo(db: Db, retencionId: string) {
  return uno<{ id: string; estado: string; enviado_en: Date; desafio_desde: Date | null; regreso_en: Date | null }>(
    db,
    `SELECT id, estado, enviado_en, desafio_desde, regreso_en FROM pago WHERE retencion_id = $1 AND estado IN ${EN_VUELO} ORDER BY creado_en DESC LIMIT 1`,
    [retencionId],
  );
}

/** Momento hasta el que la retención se extiende por un pago en vuelo (S-31, S-67). */
export function finExtension(r: Retencion, p: { estado: string; enviado_en: Date; desafio_desde: Date | null; regreso_en: Date | null }): Date {
  if (p.estado === 'En autenticación') {
    const base = p.regreso_en ? p.regreso_en.getTime() + r.par07 * 1000 : p.desafio_desde!.getTime() + r.par31 * 60_000;
    return new Date(base);
  }
  return new Date((p.regreso_en ?? p.enviado_en).getTime() + r.par07 * 1000);
}

/**
 * Vence la retención si su tiempo base terminó y no hay un pago en vuelo (S-31).
 * Devuelve true si quedó expirada.
 */
export async function vencerSiCorresponde(c: Db, r: Retencion, ahora: Date): Promise<boolean> {
  if (r.estado !== 'activa' || ahora.getTime() < r.vence_base.getTime()) return false;
  const p = await pagoEnVuelo(c, r.id);
  if (p) {
    await encolar(c, 'retencion.vencer', { id: r.id }, { ejecutarEn: new Date(finExtension(r, p).getTime() + 1000), claveUnica: `retencion.vencer:${r.id}:${p.id}:${p.estado}` });
    return false;
  }
  await c.query(`UPDATE retencion SET estado = 'expirada', terminada_en = $2, mensaje = $3 WHERE id = $1`, [r.id, r.vence_base, T.retencionVencida]);
  await liberarTurno(c, r.turno_id);
  await auditar({ usuarioId: r.paciente_id, rol: 'paciente' }, { accion: 'Retención expirada', entidad: 'retencion', entidadId: r.id, resultado: RESULTADO.exito }, c);
  return true;
}

registrarManejador('retencion.vencer', async ({ id }: { id: string }) => {
  await tx(async (c) => {
    const r = await uno<Retencion>(c, 'SELECT * FROM retencion WHERE id = $1 FOR UPDATE', [id]);
    if (r) await vencerSiCorresponde(c, r, reloj.now());
  });
});

/** Expira (si corresponde) y devuelve la retención activa del paciente. */
async function retencionActivaDe(c: Db, pacienteId: string, ahora: Date): Promise<Retencion | undefined> {
  const r = await uno<Retencion>(c, `SELECT * FROM retencion WHERE paciente_id = $1 AND estado = 'activa' FOR UPDATE`, [pacienteId]);
  if (r && (await vencerSiCorresponde(c, r, ahora))) return undefined;
  return r;
}

async function resumen(db: Db, r: Retencion, ahora: Date) {
  const t = (await turnoDetalle(db, r.turno_id))!;
  const { valores: p } = await parametrosVigentes(db);
  const vuelo = await pagoEnVuelo(db, r.id);
  const ultimo = await uno<{ id: string; estado: string; mensaje: string | null; ultimos4: string | null; cita_id: string | null; tx_id: string | null }>(
    db,
    'SELECT id, estado, mensaje, ultimos4, cita_id, tx_id FROM pago WHERE retencion_id = $1 ORDER BY creado_en DESC LIMIT 1',
    [r.id],
  );
  const cita = await uno<{ id: string; codigo: string; estado: string }>(db, 'SELECT id, codigo, estado FROM cita WHERE retencion_id = $1', [r.id]);
  const restantes = r.estado === 'activa' ? Math.max(0, Math.ceil((r.vence_base.getTime() - ahora.getTime()) / 1000)) : 0;
  const pasarelaAbierta = r.estado === 'activa' && (await breaker.abierto('pasarela'));
  const cob = await infoEps(db, r, t, ahora);
  return {
    id: r.id,
    estado: r.estado,
    mensaje: r.mensaje,
    turnoId: t.id,
    resumen: lineaResumen(t, r.monto),
    medico: t.medico,
    especialidad: t.especialidad,
    sede: t.sede,
    direccion: t.direccion,
    fecha: formatoFecha(t.inicio, t.zona),
    hora: formatoHora(t.inicio, t.zona),
    duracionMin: Math.round((t.fin.getTime() - t.inicio.getTime()) / 60000),
    monto: r.monto,
    cancelacion: textoCancelacion(t.inicio, p['PAR-10'] as number, t.zona, p['PAR-11'] as number, ahora),
    segundosRestantes: restantes,
    venceA: formatoHora(r.vence_base, t.zona),
    aviso3DS: T.avisoTresDS(r.par31),
    coberturas: cob.coberturas,
    cobertura: r.cobertura,
    eps: cob.eps,
    reprogramaCitaId: r.reprograma_cita_id,
    intentosRestantes: Math.max(0, r.par09 - r.intentos_fallidos),
    pagoNoDisponible: pasarelaAbierta ? T.pagoNoDisponible(formatoHora(r.vence_base, t.zona)) : null,
    pagoEnCurso: !!vuelo,
    puedeCancelar: r.estado === 'activa' && !vuelo,
    avisoProcesando: vuelo ? T.procesandoPago : null,
    pago: ultimo ? { id: ultimo.id, estado: ultimo.estado, mensaje: ultimo.mensaje, ultimos4: ultimo.ultimos4 } : null,
    cita: cita ? { ...cita, correo: cita.estado === 'Confirmada' ? await avisoCorreo(db, r.paciente_id) : null } : null,
  };
}

@Controller()
export class RetencionesController {
  /** Retener un turno (idempotente para el mismo paciente y turno). */
  @Post('retenciones')
  @HttpCode(201)
  async retener(@Body() b: { turnoId?: string }, @Req() req: Request) {
    const s = await exigirRol(req, ['paciente'], 'Retención de turno', 'turno', b?.turnoId);
    if (!esUuid(b?.turnoId)) throw err.dato(T.turnoNoDisponible, 'TURNO');
    const turnoId = b.turnoId;
    return tx((c) => crearRetencion(c, s, turnoId));
  }

  /** Resumen de la retención: solo su dueño (403 idéntico para ajenas e inexistentes). */
  @Get('retenciones/:id')
  async ver(@Param('id') id: string, @Req() req: Request) {
    const s = await exigirRol(req, ['paciente'], 'Consulta de resumen', 'retencion', id);
    return tx(async (c) => {
      const r = await propia(c, s, id, 'Consulta de resumen');
      const ahora = reloj.now();
      if (await vencerSiCorresponde(c, r, ahora)) Object.assign(r, (await uno<Retencion>(c, 'SELECT * FROM retencion WHERE id = $1', [id]))!);
      return resumen(c, r, ahora);
    });
  }

  /** "Volver" o "Cancelar" desde el resumen: libera el turno al instante (S-88: no con pago en vuelo). */
  @Delete('retenciones/:id')
  @HttpCode(200)
  async cancelar(@Param('id') id: string, @Req() req: Request) {
    const s = await exigirRol(req, ['paciente'], 'Cancelación de retención', 'retencion', id);
    return tx(async (c) => {
      const r = await propia(c, s, id, 'Cancelación de retención');
      if (r.estado !== 'activa') return { estado: r.estado };
      if (await pagoEnVuelo(c, r.id)) throw err.conflicto(T.procesandoPago, 'PAGO_EN_CURSO');
      const ahora = reloj.now();
      await c.query(`UPDATE retencion SET estado = 'liberada', terminada_en = $2 WHERE id = $1`, [r.id, ahora]);
      await liberarTurno(c, r.turno_id);
      return { estado: 'liberada' };
    });
  }

  /** Retención activa del paciente (para retomar el flujo tras recargar). */
  @Get('mis-retenciones/activa')
  async activa(@Req() req: Request) {
    const s = await exigirRol(req, ['paciente'], 'Consulta de retención activa');
    return tx(async (c) => {
      const r = await retencionActivaDe(c, s.usuarioId, reloj.now());
      return r ? resumen(c, r, reloj.now()) : null;
    });
  }
}

/**
 * Retiene un turno para el paciente (HU-4.2). Con `reprograma` se retiene el nuevo turno de una reprogramación
 * (HU-6.3): la validación propia de la reprogramación reemplaza a la de PAR-05 y la suspensión (S-106).
 */
export async function crearRetencion(
  c: Db,
  s: SesionActiva,
  turnoId: string,
  reprograma?: { citaId: string; validar: (t: TurnoDetalle) => Promise<void> },
) {
    {
      const ahora = reloj.now();
      const { valores: p } = await parametrosVigentes(c);
      // S-32: pago en verificación dentro de su ventana. En una reprogramación la regla la aplica validarReprogramable:
      // una cita Confirmada no se puede mover, pero una en Reprogramación requerida sí (AC-3.3-08, S-75)
      const ventana = reprograma ? null : await pagoEnVerificacionVigente(c, s.usuarioId, ahora);
      if (ventana !== null) throw err.conflicto(T.pagoEnVerificacionBloquea(ventana), 'PAGO_EN_VERIFICACION');

      const actual = await retencionActivaDe(c, s.usuarioId, ahora);
      if (actual?.turno_id === turnoId) return { ...(await resumen(c, actual, ahora)), existente: true };
      if (actual && (await pagoEnVuelo(c, actual.id))) throw err.conflicto(T.pagoEnCurso, 'PAGO_EN_CURSO');

      const t = await turnoDetalle(c, turnoId, true);
      if (!t) throw err.conflicto(T.turnoNoDisponible, 'TURNO');
      if (t.estado === 'Retenido') {
        const otra = await uno<Retencion>(c, `SELECT * FROM retencion WHERE turno_id = $1 AND estado = 'activa' FOR UPDATE`, [t.id]);
        if (otra) await vencerSiCorresponde(c, otra, ahora);
        t.estado = (await uno<{ estado: string }>(c, 'SELECT estado FROM turno WHERE id = $1', [t.id]))!.estado;
      }
      if (t.estado !== 'Libre' || (await turnoCerrado(c, t))) {
        throw err.conflicto(T.turnoTomado, 'TURNO_TOMADO', { cercanos: await turnosCercanos(c, t, ahora) });
      }
      // S-68: revalidación de la antelación mínima y del horizonte
      if (t.inicio.getTime() < ahora.getTime() + (p['PAR-04'] as number) * 60_000) throw err.conflicto(T.muyPronto, 'MUY_PRONTO');
      const ultimo = await ultimoDiaReservable(c, ahora, t.zona);
      if (fechaSede(t.inicio, t.zona) > ultimo) {
        const [a, m, d] = ultimo.split('-');
        throw err.conflicto(T.soloHasta(`${d}/${m}/${a}`), 'HORIZONTE');
      }
      if (reprograma) await reprograma.validar(t);
      else {
        const regla = await validarPaciente(c, s.usuarioId, t, ahora);
        if (regla) throw err.conflicto(mensajeRegla(regla), `REGLA_${regla.clave.toUpperCase()}`);
      }
      const monto = await tarifaVigente(c, t.especialidad_id, t.sede_id, fechaSede(ahora, t.zona));
      if (!monto) throw err.conflicto(T.turnoNoDisponible, 'SIN_TARIFA');

      // PAR-06: la retención anterior sin pago en vuelo se libera
      if (actual) {
        await c.query(`UPDATE retencion SET estado = 'liberada', terminada_en = $2 WHERE id = $1`, [actual.id, ahora]);
        await liberarTurno(c, actual.turno_id);
      }
      const id = uuid7(ahora.getTime());
      const vence = new Date(ahora.getTime() + (p['PAR-01'] as number) * 60_000);
      await c.query(
        `INSERT INTO retencion (id, turno_id, paciente_id, creada_en, vence_base, par01, par07, par09, par31, monto, tarifa, reprograma_cita_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,$11)`,
        [id, t.id, s.usuarioId, ahora, vence, p['PAR-01'], p['PAR-07'], p['PAR-09'], p['PAR-31'], monto, reprograma?.citaId ?? null],
      );
      await c.query(`UPDATE turno SET estado = 'Retenido', version = version + 1 WHERE id = $1`, [t.id]);
      await encolar(c, 'retencion.vencer', { id }, { ejecutarEn: vence, claveUnica: `retencion.vencer:${id}` });
      await encolar(c, 'busqueda.invalidar', {});
      await auditar(actor(s), { accion: 'Retención de turno', entidad: 'retencion', entidadId: id, sedeId: t.sede_id, despues: { turno: t.id, monto }, resultado: RESULTADO.exito }, c);
      const r = (await uno<Retencion>(c, 'SELECT * FROM retencion WHERE id = $1', [id]))!;
      return { ...(await resumen(c, r, ahora)), existente: false };
    }
}

export async function propia(c: Db, s: SesionActiva, id: string, accion: string): Promise<Retencion> {
  const r = esUuid(id) ? await uno<Retencion>(c, 'SELECT * FROM retencion WHERE id = $1 FOR UPDATE', [id]) : undefined;
  if (!r || r.paciente_id !== s.usuarioId) return denegar(s, accion, 'retencion', id);
  return r;
}

export { resumen as resumenRetencion };
