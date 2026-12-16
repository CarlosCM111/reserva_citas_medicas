/**
 * HU-2.3 Configurar convenios EPS · HU-5.3 Validar cobertura y calcular copago (RF-003, RF-014, RNF-004,
 * S-10, S-27, S-36, S-44, S-55). La consulta a la EPS ocurre dentro de la retención y no la extiende.
 */
import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { fechaIsoValida, fechaSede } from '@medireserva/dominio';
import { RESULTADO, T } from '@medireserva/mensajes';
import { pool, q, tx, uno } from '../infra/db';
import { reloj } from '../infra/reloj';
import { err } from '../infra/errores';
import { auditar } from '../infra/auditoria';
import { actor, exigirRol, SesionActiva } from '../infra/sesion';
import { esUuid, uuid7 } from '../infra/util';
import { eps } from '../infra/eps';
import { confirmarCita, turnoDetalle } from './nucleo';
import { calcularCopago, convenioPara, epsDelPaciente } from './cobertura';
import { pagoEnVuelo, propia, resumenRetencion, Retencion, vencerSiCorresponde } from './retenciones';

/** Retención activa, propia y sin pago en vuelo (bloqueada para actualizar). */
async function retencionEditable(c: any, s: SesionActiva, id: string, accion: string): Promise<Retencion> {
  const r = await propia(c, s, id, accion);
  const ahora = reloj.now();
  if (r.estado === 'activa') await vencerSiCorresponde(c, r, ahora);
  const actual = (await uno<Retencion>(c, 'SELECT * FROM retencion WHERE id = $1', [id]))!;
  if (actual.estado !== 'activa') throw err.conflicto(actual.mensaje ?? T.reservaNoActivaSinOtra, 'RESERVA_NO_ACTIVA');
  if (await pagoEnVuelo(c, id)) throw err.conflicto(T.procesandoPago, 'PAGO_EN_CURSO');
  return actual;
}

@Controller()
export class EpsController {
  // ------------------------------------------------------------ HU-2.3 Convenios

  @Get('admin/convenios')
  async convenios(@Req() req: Request) {
    await exigirRol(req, ['admin_general'], 'Consulta de convenios EPS');
    const lista = await q(
      pool,
      `SELECT c.id, e.nombre AS eps, es.nombre AS especialidad, s.nombre AS sede, c.cubierta, c.tipo, c.valor::float AS valor,
              c.requiere_autorizacion AS "requiereAutorizacion", c.vigente_desde::text AS "vigenteDesde", c.vigente_hasta::text AS "vigenteHasta"
       FROM convenio_eps c JOIN eps e ON e.id = c.eps_id JOIN especialidad es ON es.id = c.especialidad_id LEFT JOIN sede s ON s.id = c.sede_id
       ORDER BY e.nombre, es.nombre`,
    );
    const epsLista = await q(pool, 'SELECT id, nombre FROM eps WHERE activa ORDER BY nombre');
    return { convenios: lista, eps: epsLista };
  }

  /** Guarda un convenio. Porcentaje de 0 a 100 (dos decimales) o copago fijo entero ≥ 0 (AC-2.3-04). */
  @Post('admin/convenios')
  @HttpCode(201)
  async guardarConvenio(
    @Body()
    b: { epsId?: string; especialidadId?: string; sedeId?: string | null; cubierta?: boolean; tipo?: string; valor?: number; requiereAutorizacion?: boolean; vigenteDesde?: string; vigenteHasta?: string | null },
    @Req() req: Request,
  ) {
    const s = await exigirRol(req, ['admin_general'], 'Configuración de convenio EPS', 'convenio_eps');
    if (!esUuid(b?.epsId) || !esUuid(b?.especialidadId) || (b.sedeId != null && !esUuid(b.sedeId))) throw err.dato(T.datoInvalido);
    const cubierta = b.cubierta !== false;
    const tipo = b.tipo === 'fijo' ? 'fijo' : 'porcentaje';
    const valor = Number(b.valor ?? 0);
    if (tipo === 'porcentaje' && (!Number.isFinite(valor) || valor < 0 || valor > 100 || Math.round(valor * 100) !== valor * 100)) throw err.dato(T.porcentajeFuera, 'PORCENTAJE');
    if (tipo === 'fijo' && (!Number.isInteger(valor) || valor < 0)) throw err.dato(T.fijoInvalido, 'FIJO');
    const ahora = reloj.now();
    const desde = fechaIsoValida(b.vigenteDesde) ? b.vigenteDesde : fechaSede(ahora);
    const hasta = b.vigenteHasta && fechaIsoValida(b.vigenteHasta) ? b.vigenteHasta : null;
    const id = uuid7(ahora.getTime());
    return tx(async (c) => {
      await c.query(
        `INSERT INTO convenio_eps (id, eps_id, especialidad_id, sede_id, cubierta, tipo, valor, requiere_autorizacion, vigente_desde, vigente_hasta, creado_en)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [id, b.epsId, b.especialidadId, b.sedeId ?? null, cubierta, tipo, valor, !!b.requiereAutorizacion, desde, hasta, ahora],
      );
      await auditar(actor(s), { accion: 'Configuración de convenio EPS', entidad: 'convenio_eps', entidadId: id, despues: { tipo, valor, cubierta }, resultado: RESULTADO.exito }, c);
      return { id };
    });
  }

  /** Calculadora de copago para el administrador (mismo cálculo que el flujo de pago). */
  @Post('admin/convenios/copago')
  @HttpCode(200)
  async copago(@Body() b: { tarifa?: number; tipo?: string; valor?: number }, @Req() req: Request) {
    await exigirRol(req, ['admin_general'], 'Cálculo de copago');
    const tarifa = Number(b?.tarifa);
    if (!Number.isInteger(tarifa) || tarifa < 0) throw err.dato(T.datoInvalido);
    const tipo = b.tipo === 'fijo' ? 'fijo' : 'porcentaje';
    const valor = Number(b.valor ?? 0);
    if (tipo === 'porcentaje' && (valor < 0 || valor > 100)) throw err.dato(T.porcentajeFuera, 'PORCENTAJE');
    if (tipo === 'fijo' && (!Number.isInteger(valor) || valor < 0)) throw err.dato(T.fijoInvalido, 'FIJO');
    return { copago: calcularCopago(tarifa, tipo, valor) };
  }

  // ------------------------------------------------------------ HU-5.3 Cobertura en la retención

  /**
   * "Usar mi EPS": consulta con el documento de la cuenta (nunca uno que mande el cliente, AC-5.3-06),
   * con timeout PAR-07 y un solo reintento manual; con el circuit breaker abierto no consulta (S-44).
   */
  @Post('retenciones/:id/eps')
  @HttpCode(200)
  async usarEps(@Param('id') id: string, @Body() b: { autorizacion?: string; documento?: unknown }, @Req() req: Request) {
    const s = await exigirRol(req, ['paciente'], 'Validación de cobertura EPS', 'retencion', id);
    if (b && b.documento !== undefined) {
      await auditar(actor(s), {
        accion: 'Manipulación de documento EPS',
        entidad: 'retencion',
        entidadId: esUuid(id) ? id : null,
        detalle: { documentoRecibido: String(b.documento).slice(0, 40) },
        resultado: RESULTADO.denegado,
      } as any);
    }
    // 1) Validaciones y datos para la consulta (sin mantener el bloqueo durante la espera de la EPS)
    const pre = await tx(async (c) => {
      const r = await retencionEditable(c, s, id, 'Validación de cobertura EPS');
      const t = (await turnoDetalle(c, r.turno_id))!;
      const p = await epsDelPaciente(c, s.usuarioId);
      const ahora = reloj.now();
      const conv = p ? await convenioPara(c, p.eps_id, t.especialidad_id, t.sede_id, fechaSede(ahora, t.zona)) : undefined;
      const fin = async (mensaje: string) => {
        await c.query(`UPDATE retencion SET eps_mensaje = $2, cobertura = 'particular', monto = COALESCE(tarifa, monto), eps_id = NULL, autorizacion = NULL WHERE id = $1`, [id, mensaje]);
        return { listo: true as const };
      };
      if (!p || !conv || !conv.cubierta) return fin(T.epsNoCubreMediReserva);
      if (r.eps_sin_respuesta >= 2) return fin(T.epsNoResponde);
      const autorizacion = typeof b?.autorizacion === 'string' ? b.autorizacion.trim().toUpperCase() : '';
      if (conv.requiere_autorizacion && !autorizacion) throw err.dato(T.ingresaAutorizacion, 'AUTORIZACION');
      return { listo: false as const, r, t, p, conv, autorizacion, timeoutMs: r.par07 * 1000 };
    });
    if (!pre.listo) {
      const { t, p, conv, autorizacion, timeoutMs } = pre;
      const res = await eps.cobertura({ documento: p.documento, tipo: p.tipo_doc, eps: p.eps, especialidad: t.especialidad }, timeoutMs);
      let mensaje: string | null = null;
      let sinRespuesta = false;
      if (res.tipo === 'breaker') mensaje = T.epsNoResponde;
      else if (res.tipo === 'sin_respuesta') sinRespuesta = true;
      else if (!res.afiliado || !res.activo) mensaje = T.epsInactiva;
      else if (!res.cubre) mensaje = T.epsNoCubre;
      else if (conv.requiere_autorizacion) {
        const v = await eps.autorizacionValida({ numero: autorizacion, fecha: fechaSede(t.inicio, t.zona), eps: p.eps, documento: p.documento }, timeoutMs);
        if (v === null) sinRespuesta = true;
        else if (!v) mensaje = T.autorizacionInvalida;
      }
      await tx(async (c) => {
        const actual = await uno<Retencion>(c, 'SELECT * FROM retencion WHERE id = $1 FOR UPDATE', [id]);
        if (!actual || actual.estado !== 'activa') return;
        if (sinRespuesta) {
          const n = actual.eps_sin_respuesta + 1;
          await c.query(`UPDATE retencion SET eps_sin_respuesta = $2, eps_mensaje = $3 WHERE id = $1`, [id, n, n >= 2 ? T.epsNoResponde : T.epsSinRespuestaReintentar]);
        } else if (res.tipo === 'breaker') {
          await c.query(`UPDATE retencion SET eps_sin_respuesta = 2, eps_mensaje = $2 WHERE id = $1`, [id, mensaje]);
        } else if (mensaje) {
          await c.query(`UPDATE retencion SET eps_mensaje = $2 WHERE id = $1`, [id, mensaje]);
        } else {
          const tarifa = actual.tarifa ?? actual.monto;
          const copago = calcularCopago(tarifa, conv.tipo, conv.valor);
          await c.query(
            `UPDATE retencion SET cobertura = $2, eps_id = $3, autorizacion = $4, monto = $5, eps_mensaje = NULL WHERE id = $1`,
            [id, p.eps, p.eps_id, autorizacion || null, copago],
          );
          await auditar(actor(s), { accion: 'Cobertura EPS validada', entidad: 'retencion', entidadId: id, despues: { eps: p.eps, copago }, resultado: RESULTADO.exito }, c);
        }
      });
    }
    return tx(async (c) => resumenRetencion(c, (await uno<Retencion>(c, 'SELECT * FROM retencion WHERE id = $1', [id]))!, reloj.now()));
  }

  /** "Pagar como particular": vuelve a la tarifa congelada en la misma retención. */
  @Post('retenciones/:id/particular')
  @HttpCode(200)
  async particular(@Param('id') id: string, @Req() req: Request) {
    const s = await exigirRol(req, ['paciente'], 'Pago particular', 'retencion', id);
    return tx(async (c) => {
      await retencionEditable(c, s, id, 'Pago particular');
      await c.query(`UPDATE retencion SET cobertura = 'particular', monto = COALESCE(tarifa, monto), eps_id = NULL, autorizacion = NULL, eps_mensaje = NULL WHERE id = $1`, [id]);
      return resumenRetencion(c, (await uno<Retencion>(c, 'SELECT * FROM retencion WHERE id = $1', [id]))!, reloj.now());
    });
  }

  /** Copago 0: la cita se confirma sin pasar por la pasarela (S-10), aunque su circuit breaker esté abierto. */
  @Post('retenciones/:id/confirmar')
  @HttpCode(200)
  async confirmarSinPago(@Param('id') id: string, @Req() req: Request) {
    const s = await exigirRol(req, ['paciente'], 'Confirmación sin pago', 'retencion', id);
    return tx(async (c) => {
      const r = await retencionEditable(c, s, id, 'Confirmación sin pago');
      if (r.cobertura === 'particular' || r.monto !== 0) throw err.conflicto(T.conflicto, 'REQUIERE_PAGO');
      const ahora = reloj.now();
      const cita = await confirmarCita(c, { pacienteId: s.usuarioId, turnoId: r.turno_id, retencionId: r.id, monto: 0, cobertura: r.cobertura }, ahora);
      await auditar(actor(s), { accion: 'Cita confirmada con copago 0', entidad: 'cita', entidadId: cita.id, resultado: RESULTADO.exito }, c);
      return resumenRetencion(c, (await uno<Retencion>(c, 'SELECT * FROM retencion WHERE id = $1', [id]))!, ahora);
    });
  }
}
