/**
 * HU-6.2 Cancelar mi cita · HU-6.3 Reprogramar mi cita (RF-004, RF-010, RF-002, RF-014, S-35, S-42, S-82, S-104, S-106).
 * Reembolso con PAR-10 y PAR-11 congelados en la cita, redondeado al peso mitad hacia arriba, medido en el momento
 * de confirmar. La reprogramación intercambia los turnos en una sola transacción y conserva código, pago y precio.
 */
import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { fechaSede } from '@medireserva/dominio';
import { formatoCOP, formatoFecha, formatoHora, RESULTADO, T } from '@medireserva/mensajes';
import { esQa } from '../config';
import { Db, pool, q, tx, uno } from '../infra/db';
import { reloj } from '../infra/reloj';
import { err, NegocioError } from '../infra/errores';
import { parametrosVigentes } from '../infra/parametros';
import { auditar } from '../infra/auditoria';
import { actor, denegar, exigirRol, SesionActiva } from '../infra/sesion';
import { esUuid, uuid7 } from '../infra/util';
import { encolar, registrarManejador } from '../infra/trabajos';
import { redis } from '../infra/redis';
import { eps } from '../infra/eps';
import { auditarDestinoIgnorado } from './reembolsos';
import { avisoCorreo, mensajeRegla, pagoEnVerificacionVigente, tarifaVigente, validarPaciente } from './nucleo';
import { anularAutorizacionEps, CitaCambio, cuando, pagoAprobado, soltarTurno, SQL_CITA } from './base-cita';
import { calcularCopago, convenioPara } from './cobertura';
import { iniciarReembolso } from './reembolsos';
import { anularRecordatorios, notificar, programarRecordatorios } from './notificaciones';
import { crearRetencion, Retencion, resumenRetencion, vencerSiCorresponde } from './retenciones';

/** Cita propia del paciente; 403 idéntico para ajenas e inexistentes (AC-6.2-06). */
async function propia(c: Db, s: SesionActiva, id: string, accion: string, bloquear = false): Promise<CitaCambio> {
  if (esUuid(id) && bloquear) await c.query('SELECT 1 FROM cita WHERE id = $1 FOR UPDATE', [id]);
  const f = esUuid(id) ? await uno<CitaCambio>(c, SQL_CITA, [id]) : undefined;
  if (!f || f.paciente_id !== s.usuarioId) return denegar(s, accion, 'cita', id);
  return f;
}

interface Cotizacion {
  reembolso: number;
  penalidad: number;
  pagado: number;
  estadoFinal: 'Cancelada por paciente' | 'Cancelada por la clínica';
  limite: Date;
}

/** Cotización de la cancelación (AC-6.2-01, 03, 05, 08, 10). Lanza el error de negocio si no se puede cancelar. */
async function cotizar(c: Db, f: CitaCambio, ahora: Date): Promise<Cotizacion> {
  if (f.estado === 'Atendida' || f.estado === 'No asistió') throw err.conflicto(T.citaYaAtendida, 'YA_ATENDIDA');
  if (f.estado.startsWith('Cancelada')) throw err.conflicto(T.citaYaCancelada, 'YA_CANCELADA');
  if (ahora.getTime() >= f.inicio.getTime()) throw err.conflicto(T.citaYaEmpezo, 'YA_EMPEZO');
  if (f.estado !== 'Confirmada' && f.estado !== 'Reprogramación requerida') throw err.conflicto(T.conflicto, 'ESTADO');
  const { valores: pv } = await parametrosVigentes(c);
  const par10 = f.par10 ?? (pv['PAR-10'] as number);
  const par11 = f.par11 ?? (pv['PAR-11'] as number);
  const pago = await pagoAprobado(c, f.id);
  const pagado = pago ? Math.min(pago.monto, f.monto || pago.monto) : 0;
  const limite = new Date(f.inicio.getTime() - par10 * 3600_000);
  if (f.estado === 'Reprogramación requerida') return { reembolso: pagado, penalidad: 0, pagado, estadoFinal: 'Cancelada por la clínica', limite };
  // S-35: con 24 h 00 min 00 s exactas aún hay reembolso completo
  const reembolso = ahora.getTime() <= limite.getTime() ? pagado : Math.floor((pagado * (100 - par11) + 50) / 100);
  return { reembolso, penalidad: pagado - reembolso, pagado, estadoFinal: 'Cancelada por paciente', limite };
}

// ---------------------------------------------------------------- Anulación de la autorización EPS (AC-6.2-09)

const ESPERAS_EPS_MIN = [1, 5, 15];

registrarManejador('eps.anular', async ({ id }: { id: string }, ctx) => {
  const a = await uno<{ id: string; autorizacion: string; estado: string; intentos: number; creado_en: Date; eps: string; codigo: string }>(
    pool,
    `SELECT a.id, a.autorizacion, a.estado, a.intentos, a.creado_en, e.nombre AS eps, c.codigo FROM anulacion_eps a JOIN eps e ON e.id = a.eps_id JOIN cita c ON c.id = a.cita_id WHERE a.id = $1`,
    [id],
  );
  if (!a || a.estado !== 'pendiente') return;
  const ok = await eps.anular({ numero: a.autorizacion, eps: a.eps, motivo: 'Cancelación de la cita' }, 10_000);
  await tx(async (c) => {
    const intentos = a.intentos + 1;
    if (ok) {
      await c.query(`UPDATE anulacion_eps SET estado = 'anulada', intentos = $2, resuelto_en = $3 WHERE id = $1`, [id, intentos, ctx.ejecutarEn]);
      return;
    }
    const { valores: pv } = await parametrosVigentes(c);
    if (intentos <= (pv['PAR-25'] as number)) {
      const prox = new Date(a.creado_en.getTime() + (ESPERAS_EPS_MIN[intentos - 1] ?? 15 * intentos) * 60_000);
      await c.query(`UPDATE anulacion_eps SET intentos = $2 WHERE id = $1`, [id, intentos]);
      await encolar(c, 'eps.anular', { id }, { ejecutarEn: prox, claveUnica: `eps.anular:${id}:${intentos}` });
      return;
    }
    // Bandeja de conciliación EPS del Administrador general (S-76)
    await c.query(`UPDATE anulacion_eps SET estado = 'pendiente_gestion', intentos = $2 WHERE id = $1`, [id, intentos]);
    await c.query(`INSERT INTO alerta (tipo, clave, detalle, creada_en) VALUES ('anulacion_eps', $1, $2, $3) ON CONFLICT DO NOTHING`, [
      id,
      JSON.stringify({ texto: T.anulacionEpsPendiente(a.codigo), autorizacion: a.autorizacion, eps: a.eps }),
      ctx.ejecutarEn,
    ]);
  });
});

// ---------------------------------------------------------------- API

@Controller()
export class CambiosController {
  /** Cotización: "Te devolveremos X COP" antes de confirmar (MSG-22). */
  @Get('citas/:id/cancelacion')
  async cotizacion(@Param('id') id: string, @Req() req: Request) {
    const s = await exigirRol(req, ['paciente'], 'Cotización de cancelación', 'cita', id);
    const f = await propia(pool, s, id, 'Cotización de cancelación');
    const k = await cotizar(pool, f, reloj.now());
    return { reembolso: k.reembolso, penalidad: k.penalidad, pagado: k.pagado, texto: T.devolveremos(formatoCOP(k.reembolso)), estadoFinal: k.estadoFinal };
  }

  /**
   * Confirma la cancelación. Si el monto mostrado ya no corresponde (la cotización cruzó el límite), no se aplica
   * y se pide confirmar de nuevo (AC-6.2-07). Una segunda cancelación simultánea responde "ya fue cancelada" (AC-6.2-04).
   */
  @Post('citas/:id/cancelar')
  @HttpCode(200)
  async cancelar(@Param('id') id: string, @Body() b: { montoMostrado?: number }, @Req() req: Request) {
    const s = await exigirRol(req, ['paciente'], 'Cancelación de cita', 'cita', id);
    await auditarDestinoIgnorado(actor(s), b, 'cita', id);
    return tx(async (c) => {
      const f = await propia(c, s, id, 'Cancelación de cita', true);
      const ahora = reloj.now();
      const k = await cotizar(c, f, ahora);
      if (typeof b?.montoMostrado === 'number' && b.montoMostrado !== k.reembolso) {
        // EC-V2-12: si el bloqueo se confirmó primero, la cancelación se recalcula al 100 % y se confirma de nuevo
        const mensaje =
          k.estadoFinal === 'Cancelada por la clínica'
            ? T.afectadaSiCancelas(formatoCOP(k.reembolso))
            : k.reembolso < b.montoMostrado
              ? T.plazoTermino(formatoHora(k.limite, f.zona))
              : T.devolveremos(formatoCOP(k.reembolso));
        throw err.conflicto(mensaje, 'COTIZACION_CAMBIO', { reembolso: k.reembolso, texto: T.devolveremos(formatoCOP(k.reembolso)) });
      }
      await c.query(`UPDATE cita SET estado = $2, cancelada_en = $3, actualizada_en = $3, motivo_estado = $4 WHERE id = $1`, [
        id,
        k.estadoFinal,
        ahora,
        k.estadoFinal === 'Cancelada por la clínica' ? 'Cancelada desde Reprogramación requerida' : 'Cancelada por el paciente',
      ]);
      await soltarTurno(c, f.turno_id, ['Ocupado']);
      await anularRecordatorios(c, id, T.descartadoCancelada);
      const pago = await pagoAprobado(c, id);
      if (pago && k.reembolso > 0) await iniciarReembolso(c, pago, 'cancelacion', k.reembolso, T.citaCancelada, ahora);
      await anularAutorizacionEps(c, f, ahora);
      const texto = `Tu cita ${f.codigo} de ${f.especialidad} con ${f.medico} del ${cuando(f)} fue cancelada.${k.reembolso > 0 ? ` ${T.devolveremos(formatoCOP(k.reembolso))}.` : ''}`;
      await notificar(c, { usuarioId: f.paciente_id, citaId: id, evento: 'cancelacion', asunto: T.asuntoCancelacion, texto, momento: ahora });
      await auditar(actor(s), { accion: 'Cancelación de cita', entidad: 'cita', entidadId: id, sedeId: f.sede_id, antes: { estado: f.estado }, despues: { estado: k.estadoFinal, reembolso: k.reembolso }, resultado: RESULTADO.exito }, c);
      return { estado: k.estadoFinal, reembolso: k.reembolso, texto: T.devolveremos(formatoCOP(k.reembolso)), mensaje: T.citaCancelada };
    });
  }

  /** Paso 1 de la reprogramación: retener el nuevo turno (misma sede y especialidad; libera otra retención, TC-4.2-05). */
  @Post('citas/:id/reprogramacion/retener')
  @HttpCode(201)
  async retenerNuevo(@Param('id') id: string, @Body() b: { turnoId?: string }, @Req() req: Request) {
    const s = await exigirRol(req, ['paciente'], 'Reprogramación de cita', 'cita', id);
    if (!esUuid(b?.turnoId)) throw err.dato(T.turnoNoDisponible, 'TURNO');
    const turnoId = b.turnoId;
    try {
      return await tx(async (c) => {
        const f = await propia(c, s, id, 'Reprogramación de cita', true);
        const ahora = reloj.now();
        await validarReprogramable(c, f, ahora, s.usuarioId);
        return crearRetencion(c, s, turnoId, {
          citaId: id,
          validar: async (t) => {
            if (t.id === f.turno_id) throw err.conflicto(T.turnoNoDisponible, 'MISMO_TURNO');
            // En Reprogramación requerida se puede elegir cualquier sede (HU-3.3)
            if (f.estado !== 'Reprogramación requerida' && t.sede_id !== f.sede_id) throw err.conflicto(T.reprogramarMismaSede, 'OTRA_SEDE');
            if (t.especialidad_id !== f.especialidad_id) throw err.conflicto(T.reprogramarMismaEspecialidad, 'OTRA_ESPECIALIDAD');
            const regla = await validarPaciente(c, s.usuarioId, t, ahora, { citaId: id });
            if (regla) throw err.conflicto(mensajeRegla(regla), `REGLA_${regla.clave.toUpperCase()}`);
          },
        });
      });
    } catch (e) {
      if (e instanceof NegocioError && e.codigo === 'TURNO_TOMADO') throw err.conflicto(T.turnoTomadoReprogramar, 'TURNO_TOMADO', e.extra);
      throw e;
    }
  }

  /**
   * Paso 2: confirmar el intercambio. La antelación se mide en este momento (AC-6.3-04); en una cita EPS se revalida
   * la autorización para la nueva fecha (AC-6.3-07). Ante cualquier error no queda ningún cambio parcial (AC-6.3-02).
   */
  @Post('citas/:id/reprogramacion/confirmar')
  @HttpCode(200)
  async confirmar(@Param('id') id: string, @Body() b: { retencionId?: string }, @Req() req: Request) {
    const s = await exigirRol(req, ['paciente'], 'Reprogramación de cita', 'cita', id);
    const retId = b?.retencionId;
    if (!esUuid(retId)) throw err.dato(T.reservaNoActivaSinOtra, 'RETENCION');
    const soltar = async (mensaje: string) => {
      await tx(async (c) => {
        const r = await uno<Retencion>(c, `SELECT * FROM retencion WHERE id = $1 AND estado = 'activa' FOR UPDATE`, [retId]);
        if (r) {
          await c.query(`UPDATE retencion SET estado = 'liberada', terminada_en = $2, mensaje = $3 WHERE id = $1`, [r.id, reloj.now(), mensaje]);
          await soltarTurno(c, r.turno_id, ['Retenido']);
        }
      });
    };
    // 1) Comprobaciones previas sin bloquear durante la consulta a la EPS
    const pre = await tx(async (c) => {
      const f = await propia(c, s, id, 'Reprogramación de cita', true);
      const r = await uno<Retencion>(c, 'SELECT * FROM retencion WHERE id = $1 FOR UPDATE', [retId]);
      if (!r || r.paciente_id !== s.usuarioId || r.reprograma_cita_id !== id) return denegar(s, 'Reprogramación de cita', 'retencion', retId);
      const ahora = reloj.now();
      if (r.estado === 'activa') await vencerSiCorresponde(c, r, ahora);
      const actual = (await uno<Retencion>(c, 'SELECT * FROM retencion WHERE id = $1', [retId]))!;
      if (actual.estado !== 'activa') throw err.conflicto(actual.mensaje ?? T.reservaNoActivaSinOtra, 'RESERVA_NO_ACTIVA');
      // S-60: el bloqueo se confirmó primero sobre el turno elegido (EC-V2-10)
      if (actual.bloqueada_en) return { bloqueada: true as const, f, nuevo: undefined };
      const nuevo = (await uno<{ inicio: Date; zona: string }>(c, `SELECT t.inicio, s.zona_iana AS zona FROM turno t JOIN sede s ON s.id = t.sede_id WHERE t.id = $1`, [actual.turno_id]))!;
      return { f, nuevo };
    });
    if ('bloqueada' in pre) {
      await soltar(T.turnoNoDisponible);
      throw err.conflicto(T.turnoNoDisponible, 'TURNO_BLOQUEADO');
    }
    const { f, nuevo } = pre;
    const afectada = f.estado === 'Reprogramación requerida';
    const { valores: pv } = await parametrosVigentes(pool);
    const par15 = f.par15 ?? (pv['PAR-15'] as number);
    if (!afectada && reloj.now().getTime() > f.inicio.getTime() - par15 * 3600_000) {
      await soltar(T.reprogramarSinAntelacion(par15));
      throw err.conflicto(T.reprogramarSinAntelacion(par15), 'SIN_ANTELACION');
    }
    // En Reprogramación requerida la clínica asume la cobertura que no alcance (S-43, S-76): no se revalida
    if (!afectada && f.autorizacion && f.eps) {
      const p = await uno<{ tipo_doc: string; documento_original: string }>(pool, 'SELECT tipo_doc, documento_original FROM usuario WHERE id = $1', [s.usuarioId]);
      const v = await eps.autorizacionValida(
        { numero: f.autorizacion, fecha: fechaSede(nuevo.inicio, nuevo.zona), eps: f.eps, documento: p?.documento_original ?? '' },
        (pv['PAR-07'] as number) * 1000,
      );
      if (v === null) {
        await soltar(T.coberturaNoValidada);
        throw err.conflicto(T.coberturaNoValidada, 'EPS_SIN_RESPUESTA');
      }
      if (!v) {
        await soltar(T.autorizacionNoCubreFecha);
        throw err.conflicto(T.autorizacionNoCubreFecha, 'AUTORIZACION_FECHA');
      }
    }
    // 2) Intercambio atómico
    try {
      return await tx(async (c) => {
        const g = await propia(c, s, id, 'Reprogramación de cita', true);
        const r = await uno<Retencion>(c, `SELECT * FROM retencion WHERE id = $1 AND estado = 'activa' FOR UPDATE`, [retId]);
        if (!r) throw err.conflicto(T.reservaNoActivaSinOtra, 'RESERVA_NO_ACTIVA');
        const ahora = reloj.now();
        const esAfectada = g.estado === 'Reprogramación requerida';
        if (!esAfectada && ahora.getTime() > g.inicio.getTime() - par15 * 3600_000) throw err.conflicto(T.reprogramarSinAntelacion(par15), 'SIN_ANTELACION');
        await validarReprogramable(c, g, ahora, s.usuarioId);
        const ocupado = await c.query(`UPDATE turno SET estado = 'Ocupado', version = version + 1 WHERE id = $1 AND estado = 'Retenido'`, [r.turno_id]);
        if (!ocupado.rowCount) throw err.conflicto(T.turnoTomadoReprogramar, 'TURNO_TOMADO');
        if (esQa() && (await redis.get('qa:fallo:reprogramacion'))) throw new Error('Fallo inyectado en la reprogramación (QA)');
        await soltarTurno(c, g.turno_id, ['Ocupado']);
        if (esAfectada) {
          // HU-3.3: vuelve a Confirmada sin consumir la reprogramación (PAR-14); la clínica asume las diferencias
          const cobertura = await coberturaTrasCambio(c, g, r.turno_id);
          await c.query(
            `UPDATE cita SET turno_id = $2, estado = 'Confirmada', plazo_respuesta = NULL, reprogramada_en = $3, actualizada_en = $3, par16 = $4, cobertura = $5 WHERE id = $1`,
            [id, r.turno_id, ahora, JSON.stringify(pv['PAR-16']), cobertura],
          );
          await encolar(c, 'comprobante.enviar', { citaId: id }, { claveUnica: `comprobante:${id}:${r.id}` });
        } else {
          // S-104: PAR-16 vigente al reprogramar; S-106: PAR-10, PAR-11, PAR-14 y PAR-15 siguen los de la confirmación original
          await c.query(
            `UPDATE cita SET turno_id = $2, reprogramaciones = reprogramaciones + 1, reprogramada_en = $3, actualizada_en = $3, par16 = $4 WHERE id = $1`,
            [id, r.turno_id, ahora, JSON.stringify(pv['PAR-16'])],
          );
        }
        await c.query(`UPDATE retencion SET estado = 'confirmada', terminada_en = $2 WHERE id = $1`, [r.id, ahora]);
        await anularRecordatorios(c, id, 'anulado: cita reprogramada');
        await programarRecordatorios(c, id, ahora);
        await encolar(c, 'busqueda.invalidar', {});
        const h = (await uno<CitaCambio>(c, SQL_CITA, [id]))!;
        const texto = `Tu cita ${h.codigo} de ${h.especialidad} cambió del ${cuando(g)} al ${cuando(h)} con ${h.medico} en ${h.sede}, ${h.direccion}.`;
        await notificar(c, { usuarioId: h.paciente_id, citaId: id, evento: 'reprogramacion', asunto: T.asuntoReprogramacion, texto, momento: ahora });
        await auditar(actor(s), { accion: 'Reprogramación de cita', entidad: 'cita', entidadId: id, sedeId: h.sede_id, antes: { turno: g.turno_id }, despues: { turno: h.turno_id }, resultado: RESULTADO.exito }, c);
        return {
          id,
          codigo: h.codigo,
          estado: h.estado,
          etiqueta: esAfectada ? null : T.reprogramada,
          cobertura: h.cobertura,
          mensaje: esAfectada ? T.nuevoTurnoConfirmado : T.citaReprogramada,
          fecha: formatoFecha(h.inicio, h.zona),
          hora: formatoHora(h.inicio, h.zona),
          medico: h.medico,
          reprogramaciones: h.reprogramaciones,
          correo: await avisoCorreo(c, h.paciente_id),
        };
      });
    } catch (e) {
      // Ningún cambio quedó aplicado: el nuevo turno vuelve a Libre y la cita original sigue igual
      await soltar(e instanceof NegocioError ? e.mensaje : T.errorInterno);
      throw e;
    }
  }

  /** Bandeja de conciliación EPS: anulaciones que la EPS no confirmó tras los reintentos (AC-6.2-09). */
  @Get('admin/eps/anulaciones')
  async anulaciones(@Req() req: Request) {
    await exigirRol(req, ['admin_general'], 'Consulta de conciliación EPS');
    return {
      anulaciones: await q(
        pool,
        `SELECT a.id, a.autorizacion, a.estado, a.intentos, a.creado_en AS "creadoEn", e.nombre AS eps, c.codigo
         FROM anulacion_eps a JOIN eps e ON e.id = a.eps_id JOIN cita c ON c.id = a.cita_id ORDER BY a.creado_en DESC`,
      ),
    };
  }

  /** Resumen de la retención de una reprogramación (pantalla "Confirmar cambio"). */
  @Get('citas/:id/reprogramacion/:retencionId')
  async verReprogramacion(@Param('id') id: string, @Param('retencionId') retencionId: string, @Req() req: Request) {
    const s = await exigirRol(req, ['paciente'], 'Reprogramación de cita', 'cita', id);
    return tx(async (c) => {
      const f = await propia(c, s, id, 'Reprogramación de cita');
      const r = esUuid(retencionId) ? await uno<Retencion>(c, 'SELECT * FROM retencion WHERE id = $1', [retencionId]) : undefined;
      if (!r || r.paciente_id !== s.usuarioId || r.reprograma_cita_id !== id) return denegar(s, 'Reprogramación de cita', 'retencion', retencionId);
      const ahora = reloj.now();
      if (await vencerSiCorresponde(c, r, ahora)) Object.assign(r, (await uno<Retencion>(c, 'SELECT * FROM retencion WHERE id = $1', [retencionId]))!);
      return {
        original: { codigo: f.codigo, fecha: formatoFecha(f.inicio, f.zona), hora: formatoHora(f.inicio, f.zona), medico: f.medico, especialidad: f.especialidad, sede: f.sede },
        nuevo: await resumenRetencion(c, r, ahora),
      };
    });
  }
}

/** Reglas que impiden reprogramar (AC-6.3-03 y AC-6.3-05). */
async function validarReprogramable(c: Db, f: CitaCambio, ahora: Date, pacienteId: string) {
  // HU-3.3: sin 24 h, sin consumir PAR-14 y aunque haya un pago en verificación o una suspensión (S-75); solo el plazo cuenta (S-60)
  if (f.estado === 'Reprogramación requerida') {
    if (f.plazo_respuesta && ahora.getTime() >= f.plazo_respuesta.getTime()) throw err.conflicto(T.plazoEleccionTermino, 'PLAZO_TERMINO');
    return;
  }
  if (f.estado === 'Cancelada por la clínica' && f.motivo_estado === 'Plazo vencido') throw err.conflicto(T.plazoEleccionTermino, 'PLAZO_TERMINO');
  if (f.estado !== 'Confirmada') throw err.conflicto(f.estado.startsWith('Cancelada') ? T.citaYaCancelada : T.conflicto, 'ESTADO');
  const { valores: pv } = await parametrosVigentes(c);
  const par14 = f.par14 ?? (pv['PAR-14'] as number);
  const par15 = f.par15 ?? (pv['PAR-15'] as number);
  if (f.reprogramaciones >= par14) throw err.conflicto(T.yaReprogramada, 'YA_REPROGRAMADA');
  if (ahora.getTime() > f.inicio.getTime() - par15 * 3600_000) throw err.conflicto(T.reprogramarAntelacion(par15), 'SIN_ANTELACION');
  const ventana = await pagoEnVerificacionVigente(c, pacienteId, ahora);
  if (ventana !== null) throw err.conflicto(T.reprogramarPagoVerificacion(ventana), 'PAGO_EN_VERIFICACION');
}


/**
 * Cobertura tras elegir turno en Reprogramación requerida (S-43, S-76): el paciente no paga más. Si la nueva sede no
 * tiene convenio con su EPS o el copago sería mayor, la clínica asume la diferencia; si es menor, no se devuelve.
 */
async function coberturaTrasCambio(c: Db, f: CitaCambio, nuevoTurnoId: string): Promise<string> {
  if (!f.eps_id) return f.cobertura;
  const t = await uno<{ sede_id: string; especialidad_id: string; inicio: Date; zona: string }>(
    c,
    `SELECT t.sede_id, t.especialidad_id, t.inicio, s.zona_iana AS zona FROM turno t JOIN sede s ON s.id = t.sede_id WHERE t.id = $1`,
    [nuevoTurnoId],
  );
  if (!t) return f.cobertura;
  const fecha = fechaSede(t.inicio, t.zona);
  const conv = await convenioPara(c, f.eps_id, t.especialidad_id, t.sede_id, fecha);
  const tarifa = await tarifaVigente(c, t.especialidad_id, t.sede_id, fecha);
  if (!conv || !conv.cubierta || tarifa === null) return T.coberturaAsumida;
  const copago = calcularCopago(tarifa, conv.tipo, conv.valor);
  return copago > f.monto ? T.coberturaAsumida : f.cobertura;
}
