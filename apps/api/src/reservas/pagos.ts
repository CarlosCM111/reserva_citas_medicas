/**
 * HU-5.2 Pagar con tarjeta · HU-5.4 Fallos de la pasarela · HU-5.5 Conciliación y éxitos tardíos
 * (RF-003, RF-011, RNF-004, RNF-007, S-08, S-11, S-31, S-33, S-60, S-67, S-77, S-78, S-93, S-101, S-105, S-109).
 *
 * Cada cambio de estado del pago se hace con el pago bloqueado (FOR UPDATE): el webhook, la consulta
 * periódica y la respuesta síncrona se aplican una sola vez (idempotencia por referencia, S-60).
 */
import { Body, Controller, Get, Headers, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { corridasIntermedias, enMantenimiento, fechaSede, instanteSede, sumarDias } from '@medireserva/dominio';
import { formatoCOP, formatoFecha, formatoHora, msg, RESULTADO, T } from '@medireserva/mensajes';
import { Db, pool, q, tx, uno } from '../infra/db';
import { reloj } from '../infra/reloj';
import { err } from '../infra/errores';
import { parametrosVigentes } from '../infra/parametros';
import { auditar } from '../infra/auditoria';
import { denegar, exigirRol, SesionActiva } from '../infra/sesion';
import { esUuid, sha256, uuid7 } from '../infra/util';
import { encolar, registrarManejador } from '../infra/trabajos';
import { encolarCorreo, enlaceWeb } from '../infra/notificador';
import { pasarela, Tx } from '../infra/pasarela';
import { log } from '../infra/log';
import { confirmarCita, finVentana, liberarTurno, nuevoCodigo, turnoCerrado, turnoDetalle, turnosCercanos, validarPaciente } from './nucleo';
import { pagoEnVuelo, Retencion, vencerSiCorresponde } from './retenciones';
import { afectarPagoEnVuelo } from './afectadas';
import { iniciarReembolso } from './reembolsos';

export interface Pago {
  id: string;
  retencion_id: string | null;
  cita_id: string | null;
  paciente_id: string;
  turno_id: string;
  referencia: string;
  tx_id: string | null;
  llave_idempotencia: string;
  intento_n: number;
  estado: string;
  monto: number;
  ultimos4: string | null;
  franquicia: string | null;
  enviado_en: Date;
  desafio_desde: Date | null;
  regreso_en: Date | null;
  verificacion_desde: Date | null;
  ventana_min: number | null;
  anulado_en: Date | null;
  resuelto_en: Date | null;
  mensaje: string | null;
}

const ZONA = 'America/Bogota';

async function cambiar(c: Db, p: Pago, estado: string, campos: Record<string, unknown> = {}, momento = reloj.now()) {
  const sets = ['estado = $2', `historial = historial || jsonb_build_array(jsonb_build_object('de', $3::text, 'a', $2::text, 'en', $4::timestamptz))`];
  const vals: unknown[] = [p.id, estado, p.estado, momento];
  for (const [k, v] of Object.entries(campos)) {
    vals.push(v);
    sets.push(`${k} = $${vals.length}`);
  }
  await c.query(`UPDATE pago SET ${sets.join(', ')} WHERE id = $1`, vals);
  Object.assign(p, { estado }, campos);
}

async function correoPaciente(c: Db, pacienteId: string, asunto: string, texto: string) {
  const u = await uno<{ correo: string; nombres: string }>(c, 'SELECT correo, nombres FROM usuario WHERE id = $1', [pacienteId]);
  if (u) await encolarCorreo(c, { para: u.correo, asunto, texto: `Hola ${u.nombres.split(' ')[0]}:\n\n${texto}\n\nMis citas: ${enlaceWeb('/mis-citas')}` });
}

async function retencionDe(c: Db, p: Pago): Promise<Retencion | undefined> {
  return p.retencion_id ? uno<Retencion>(c, 'SELECT * FROM retencion WHERE id = $1 FOR UPDATE', [p.retencion_id]) : undefined;
}

async function terminarRetencion(c: Db, r: Retencion, mensaje: string, momento: Date) {
  await c.query(`UPDATE retencion SET estado = 'expirada', terminada_en = $2, mensaje = $3 WHERE id = $1`, [r.id, momento, mensaje]);
  r.estado = 'expirada';
  await liberarTurno(c, r.turno_id);
}

/** Aprobación dentro del flujo normal (respuesta síncrona, regreso de 3-D Secure, webhook o consulta en vuelo). */
async function aprobarEnTiempo(c: Db, p: Pago, momento: Date) {
  const r = await retencionDe(c, p);
  if (!r || r.estado !== 'activa') return exitoTardio(c, p, momento);
  await turnoDetalle(c, p.turno_id, true);
  const cita = await confirmarCita(c, { pacienteId: p.paciente_id, turnoId: p.turno_id, retencionId: r.id, monto: p.monto, cobertura: r.cobertura }, momento);
  // S-73 y S-103: la clínica bloqueó el turno mientras se pagaba; el umbral se mide al aprobarse el pago
  await cambiar(c, p, 'Aprobado', { cita_id: cita.id, resuelto_en: momento, mensaje: T.citaConfirmada }, momento);
  // El pago queda Aprobado antes de tratar la cita como afectada, para que la devolución lo encuentre
  const mensaje = r.bloqueada_en ? await afectarPagoEnVuelo(c, cita.id, momento) : T.citaConfirmada;
  if (mensaje !== T.citaConfirmada) await c.query('UPDATE pago SET mensaje = $2 WHERE id = $1', [p.id, mensaje]);
  await c.query('UPDATE retencion SET mensaje = $2 WHERE id = $1', [r.id, mensaje]);
  await auditar({ usuarioId: p.paciente_id, rol: 'paciente' }, { accion: 'Pago aprobado', entidad: 'pago', entidadId: p.id, despues: { cita: cita.codigo, monto: p.monto }, resultado: RESULTADO.exito }, c);
}

/** Rechazo del banco o desafío sin aprobación (S-93 cuenta para PAR-09; S-109 decide el mensaje). */
async function intentoFallido(c: Db, p: Pago, momento: Date, tipo: 'rechazo' | 'vencido') {
  const r = await retencionDe(c, p);
  if (tipo === 'rechazo') await cambiar(c, p, 'Rechazado', { resuelto_en: momento }, momento);
  if (!r || r.estado !== 'activa') return;
  const fallidos = r.intentos_fallidos + 1;
  await c.query('UPDATE retencion SET intentos_fallidos = $2 WHERE id = $1', [r.id, fallidos]);
  r.intentos_fallidos = fallidos;
  const baseTerminada = momento.getTime() >= r.vence_base.getTime();
  let mensaje: string;
  let terminar = true;
  if (baseTerminada) mensaje = tipo === 'rechazo' ? msg('MSG-18') : T.bancoNoConfirmo;
  else if (fallidos >= r.par09) mensaje = T.pagoFallidoLiberado;
  else {
    mensaje = tipo === 'rechazo' ? T.bancoRechazo : msg('MSG-17');
    terminar = false;
  }
  // S-73: un intento en vuelo rechazado sobre un turno que la clínica bloqueó deja el turno Bloqueado
  if (r.bloqueada_en) {
    mensaje = T.horarioNoDisponibleSinCobro;
    terminar = true;
    // AC-8.3-05: el paciente recibe también el aviso por correo
    await correoPaciente(c, p.paciente_id, T.asuntoPagoNoRealizado, T.horarioNoDisponibleSinCobro);
  }
  await c.query('UPDATE pago SET mensaje = $2 WHERE id = $1', [p.id, mensaje]);
  p.mensaje = mensaje;
  if (terminar) await terminarRetencion(c, r, mensaje, baseTerminada ? new Date(Math.max(r.vence_base.getTime(), momento.getTime())) : momento);
  else await c.query('UPDATE retencion SET mensaje = $2 WHERE id = $1', [r.id, mensaje]);
}

/** HU-5.4: sin respuesta en PAR-07 → En verificación, el turno queda Libre y se avisa en pantalla y por correo. */
async function pasarAVerificacion(c: Db, p: Pago, momento: Date) {
  const { valores: pv } = await parametrosVigentes(c);
  const ventana = pv['PAR-08a'] as number;
  const r = await retencionDe(c, p);
  const codigo = await nuevoCodigo(c, momento);
  const citaId = uuid7(momento.getTime());
  await c.query(
    `INSERT INTO cita (id, codigo, turno_id, paciente_id, retencion_id, estado, monto, cobertura, creada_en, actualizada_en)
     VALUES ($1,$2,$3,$4,$5,'Pago en verificación',$6,$7,$8,$8)`,
    [citaId, codigo, p.turno_id, p.paciente_id, p.retencion_id, p.monto, r?.cobertura ?? 'particular', momento],
  );
  const mensaje = T.sinRespuestaBanco(ventana);
  await cambiar(c, p, 'En verificación', { verificacion_desde: momento, ventana_min: ventana, cita_id: citaId, mensaje }, momento);
  if (r && r.estado === 'activa') {
    await c.query(`UPDATE retencion SET estado = 'verificacion', terminada_en = $2, mensaje = $3 WHERE id = $1`, [r.id, momento, mensaje]);
    await liberarTurno(c, r.turno_id);
  }
  await correoPaciente(c, p.paciente_id, T.asuntoPagoVerificacion, mensaje);
  await programarConsulta(c, p, momento);
}

/** Consulta por referencia cada minuto dentro de la ventana; fuera de ella, en las corridas intermedias (S-77, S-105). */
async function programarConsulta(c: Db, p: Pago, desde: Date) {
  const fin = finVentana(p.verificacion_desde!, p.ventana_min!, ZONA);
  const siguiente = new Date(desde.getTime() + 60_000);
  if (siguiente.getTime() < fin.getTime()) {
    await encolar(c, 'pago.consultar', { id: p.id }, { ejecutarEn: siguiente, claveUnica: `pago.consultar:${p.id}:${siguiente.toISOString()}` });
  } else {
    const corrida = await proximaCorrida(c, new Date(Math.max(fin.getTime(), desde.getTime())));
    await encolar(c, 'pago.intermedia', { id: p.id }, { ejecutarEn: corrida, claveUnica: `pago.intermedia:${p.id}:${corrida.toISOString()}` });
  }
}

async function proximaCorrida(db: Db, desde: Date): Promise<Date> {
  const { valores: pv } = await parametrosVigentes(db);
  const horas = corridasIntermedias(pv['PAR-08c'] as number);
  const hoy = fechaSede(desde, ZONA);
  for (let d = 0; d < 3; d++)
    for (const h of horas) {
      const t = instanteSede(sumarDias(hoy, d), `${h}:00`, ZONA);
      if (t.getTime() > desde.getTime()) return t;
    }
  return new Date(desde.getTime() + 4 * 3600_000);
}

/** S-33, S-68, S-83: un éxito tardío confirma solo si se cumplen todas las condiciones; si no, se reembolsa. */
async function exitoTardio(c: Db, p: Pago, momento: Date) {
  const { valores: pv } = await parametrosVigentes(c);
  const t = (await turnoDetalle(c, p.turno_id, true))!;
  const m = formatoCOP(p.monto);
  const desde = p.verificacion_desde ?? p.anulado_en ?? p.enviado_en;
  const ventana = p.ventana_min ?? (pv['PAR-08a'] as number);
  let motivo: string | null = null;
  if (momento.getTime() >= finVentana(desde, ventana, t.zona).getTime()) motivo = T.tardioFueraVentana(m);
  // S-73 y S-103: la clínica bloqueó el turno mientras se verificaba el pago; la cita se gestiona como afectada
  const ret = await uno<{ bloqueada_en: Date | null }>(c, 'SELECT bloqueada_en FROM retencion WHERE id = $1', [p.retencion_id]);
  if (!motivo && ret?.bloqueada_en) {
    const cita = await confirmarCita(c, { pacienteId: p.paciente_id, turnoId: p.turno_id, retencionId: p.retencion_id, monto: p.monto, cobertura: 'particular', citaId: p.cita_id }, momento);
    await cambiar(c, p, 'Aprobado', { cita_id: cita.id, resuelto_en: momento, mensaje: T.citaConfirmada }, momento);
    const mensaje = await afectarPagoEnVuelo(c, cita.id, momento);
    await c.query('UPDATE pago SET mensaje = $2 WHERE id = $1', [p.id, mensaje]);
    await auditar({ usuarioId: p.paciente_id, rol: 'paciente' }, { accion: 'Éxito tardío sobre turno bloqueado', entidad: 'pago', entidadId: p.id, detalle: { mensaje }, resultado: RESULTADO.exito }, c);
    return;
  }
  if (motivo) {
    // fuera de la ventana de verificación
  } else if (t.estado === 'Ocupado') motivo = T.tardioOcupado(m);
  else if (t.estado === 'Retenido') motivo = T.tardioRetenido(m);
  else if (t.estado === 'Bloqueado' || (await turnoCerrado(c, t))) motivo = T.tardioBloqueado(m);
  else if (t.inicio.getTime() - momento.getTime() < (pv['PAR-04'] as number) * 60_000) motivo = T.tardioMuyCerca(m);
  else {
    const regla = await validarPaciente(c, p.paciente_id, t, momento);
    if (regla?.clave === 'maximo') motivo = T.tardioMaximo(regla.n, m);
    else if (regla?.clave === 'mismaHora') motivo = T.tardioMismaHora(m);
    else if (regla?.clave === 'mismaEspecialidad') motivo = T.tardioMismaEspecialidad(regla.especialidad, m);
    else if (regla?.clave === 'suspendida') motivo = T.tardioSuspendida(m);
  }
  if (!motivo) {
    const cita = await confirmarCita(c, { pacienteId: p.paciente_id, turnoId: p.turno_id, retencionId: p.retencion_id, monto: p.monto, cobertura: 'particular', citaId: p.cita_id }, momento);
    await cambiar(c, p, 'Aprobado', { cita_id: cita.id, resuelto_en: momento, mensaje: T.citaConfirmada }, momento);
    await auditar({ usuarioId: p.paciente_id, rol: 'paciente' }, { accion: 'Éxito tardío confirmado', entidad: 'pago', entidadId: p.id, resultado: RESULTADO.exito }, c);
    return;
  }
  await rechazarConReembolso(c, p, motivo, momento, 'exito_tardio');
}

async function rechazarConReembolso(c: Db, p: Pago, motivo: string, momento: Date, clave: string) {
  if (p.cita_id) {
    await c.query(`UPDATE cita SET estado = 'Expirada', motivo_estado = $2, actualizada_en = $3 WHERE id = $1 AND estado IN ('Pago en verificación','Retenida')`, [p.cita_id, motivo, momento]);
  } else {
    const citaId = uuid7(momento.getTime());
    await c.query(
      `INSERT INTO cita (id, codigo, turno_id, paciente_id, retencion_id, estado, monto, creada_en, actualizada_en, motivo_estado)
       VALUES ($1,$2,$3,$4,$5,'Expirada',$6,$7,$7,$8)`,
      [citaId, await nuevoCodigo(c, momento), p.turno_id, p.paciente_id, p.retencion_id, p.monto, momento, motivo],
    );
    await c.query('UPDATE pago SET cita_id = $2 WHERE id = $1', [p.id, citaId]);
    p.cita_id = citaId;
  }
  await cambiar(c, p, 'Aprobado', { resuelto_en: momento, mensaje: motivo }, momento);
  await iniciarReembolso(c, p, clave, p.monto, motivo, momento);
  await auditar({ usuarioId: p.paciente_id, rol: 'paciente' }, { accion: 'Éxito tardío reembolsado', entidad: 'pago', entidadId: p.id, detalle: { motivo }, resultado: RESULTADO.rechazado }, c);
}

/** S-101: cobro informado de un intento Anulado. */
async function cobroAnulado(c: Db, p: Pago, momento: Date) {
  const r = await retencionDe(c, p);
  const otro = p.retencion_id
    ? await uno<{ estado: string; cita_id: string | null }>(c, `SELECT estado, cita_id FROM pago WHERE retencion_id = $1 AND id <> $2 AND estado IN ('Aprobado','Pendiente','En autenticación') LIMIT 1`, [p.retencion_id, p.id])
    : undefined;
  if (r?.estado === 'activa' && !otro) {
    const cita = await confirmarCita(c, { pacienteId: p.paciente_id, turnoId: p.turno_id, retencionId: r.id, monto: p.monto, cobertura: r.cobertura }, momento);
    await cambiar(c, p, 'Aprobado', { cita_id: cita.id, resuelto_en: momento, mensaje: T.citaConfirmada }, momento);
    return;
  }
  if (otro?.estado === 'Aprobado' || r?.estado === 'confirmada') {
    const motivo = msg('MSG-28', { monto: String(p.monto).replace(/\B(?=(\d{3})+(?!\d))/g, '.') });
    await cambiar(c, p, 'Aprobado', { resuelto_en: momento, mensaje: motivo }, momento);
    await iniciarReembolso(c, p, 'duplicado', p.monto, motivo, momento);
    return;
  }
  await exitoTardio(c, p, momento);
}

/** Aplica el estado informado por la pasarela (respuesta, regreso, webhook o consulta). Idempotente. */
export async function aplicarEstado(c: Db, p: Pago, t: Tx | 'no_existe', momento: Date) {
  const estado = t === 'no_existe' ? 'DECLINED' : t.estado;
  if (t !== 'no_existe' && t.id && !p.tx_id) {
    await c.query('UPDATE pago SET tx_id = $2, ultimos4 = COALESCE(ultimos4, $3), franquicia = COALESCE(franquicia, $4) WHERE id = $1', [p.id, t.id, t.ultimos4 || null, t.franquicia || null]);
    p.tx_id = t.id;
  }
  switch (p.estado) {
    case 'Pendiente':
    case 'En autenticación':
      if (estado === 'APPROVED') return aprobarEnTiempo(c, p, momento);
      if (estado === 'DECLINED' || estado === 'VOIDED' || estado === 'ERROR') return intentoFallido(c, p, momento, 'rechazo');
      return;
    case 'En verificación':
      if (estado === 'APPROVED') return exitoTardio(c, p, momento);
      if (estado === 'DECLINED' || estado === 'VOIDED' || estado === 'ERROR') {
        await cambiar(c, p, 'Rechazado', { resuelto_en: momento }, momento);
        if (p.cita_id) await c.query(`UPDATE cita SET estado = 'Expirada', actualizada_en = $2 WHERE id = $1 AND estado = 'Pago en verificación'`, [p.cita_id, momento]);
      }
      return;
    case 'Anulado':
      if (estado === 'APPROVED') return cobroAnulado(c, p, momento);
      return;
    case 'Rechazado':
      if (estado === 'APPROVED') return rechazarConReembolso(c, p, T.tardioFueraVentana(formatoCOP(p.monto)), momento, 'cobro_sin_cita');
      return;
    default:
      return;
  }
}

async function pagoBloqueado(c: Db, id: string): Promise<Pago | undefined> {
  return uno<Pago>(c, 'SELECT * FROM pago WHERE id = $1 FOR UPDATE', [id]);
}

// ---------------------------------------------------------------- Trabajos

/** PAR-07 desde el envío (o desde el regreso del desafío): sin respuesta → En verificación. */
registrarManejador('pago.timeout', async ({ id }: { id: string }, ctx) => {
  const momento = ctx.ejecutarEn;
  const p0 = await uno<Pago>(pool, 'SELECT * FROM pago WHERE id = $1', [id]);
  if (!p0 || !['Pendiente', 'En autenticación'].includes(p0.estado)) return;
  const t = await pasarela.consultar(p0.tx_id ?? p0.referencia);
  await tx(async (c) => {
    const p = await pagoBloqueado(c, id);
    if (!p || !['Pendiente', 'En autenticación'].includes(p.estado)) return;
    if (t && t !== 'no_existe' && t.estado !== 'PENDING') return aplicarEstado(c, p, t, momento);
    await pasarAVerificacion(c, p, momento);
  });
});

/** PAR-31 desde que se abrió el desafío: se anula en la pasarela (S-67, S-101). */
registrarManejador('pago.desafio', async ({ id }: { id: string }, ctx) => {
  const momento = ctx.ejecutarEn;
  const p0 = await uno<Pago>(pool, 'SELECT * FROM pago WHERE id = $1', [id]);
  if (!p0 || p0.estado !== 'En autenticación' || p0.regreso_en) return;
  const t = await pasarela.consultar(p0.tx_id ?? p0.referencia);
  if (t && t !== 'no_existe' && t.estado === 'PENDING' && p0.tx_id) await pasarela.anular(p0.tx_id);
  await tx(async (c) => {
    const p = await pagoBloqueado(c, id);
    if (!p || p.estado !== 'En autenticación' || p.regreso_en) return;
    if (t && t !== 'no_existe' && (t.estado === 'APPROVED' || t.estado === 'DECLINED')) return aplicarEstado(c, p, t, momento);
    const { valores: pv } = await parametrosVigentes(c);
    await cambiar(c, p, 'Anulado', { anulado_en: momento, ventana_min: pv['PAR-08a'], resuelto_en: momento }, momento);
    await intentoFallido(c, p, momento, 'vencido');
  });
});

/** Consulta cada minuto durante la ventana de verificación (HU-5.5). */
registrarManejador('pago.consultar', async ({ id }: { id: string }, ctx) => {
  const momento = ctx.ejecutarEn;
  const p0 = await uno<Pago>(pool, 'SELECT * FROM pago WHERE id = $1', [id]);
  if (!p0 || p0.estado !== 'En verificación') return;
  if (enMantenimiento(momento, ZONA)) {
    const reanuda = instanteSede(fechaSede(momento, ZONA), '04:00:00', ZONA);
    await encolar(pool, 'pago.consultar', { id }, { ejecutarEn: reanuda, claveUnica: `pago.consultar:${id}:${reanuda.toISOString()}` });
    return;
  }
  const t = await pasarela.consultar(p0.tx_id ?? p0.referencia);
  await tx(async (c) => {
    const p = await pagoBloqueado(c, id);
    if (!p || p.estado !== 'En verificación') return;
    if (t) await aplicarEstado(c, p, t, momento);
    if (p.estado === 'En verificación') await programarConsulta(c, p, momento);
  });
});

/** Consultas intermedias ancladas a las 02:00 cada PAR-08 (c) horas, con el valor vigente al correr (S-105). */
registrarManejador('pago.intermedia', async ({ id }: { id: string }, ctx) => {
  const momento = ctx.ejecutarEn;
  const p0 = await uno<Pago>(pool, 'SELECT * FROM pago WHERE id = $1', [id]);
  if (!p0 || p0.estado !== 'En verificación') return;
  const { valores: pv } = await parametrosVigentes(pool);
  const hora = formatoHora(momento, ZONA);
  if (!corridasIntermedias(pv['PAR-08c'] as number).includes(hora)) {
    const sig = await proximaCorrida(pool, momento);
    await encolar(pool, 'pago.intermedia', { id }, { ejecutarEn: sig, claveUnica: `pago.intermedia:${id}:${sig.toISOString()}` });
    return;
  }
  const t = await pasarela.consultar(p0.tx_id ?? p0.referencia);
  await tx(async (c) => {
    const p = await pagoBloqueado(c, id);
    if (!p || p.estado !== 'En verificación') return;
    if (t) await aplicarEstado(c, p, t, momento);
    if (p.estado === 'En verificación' && momento.getTime() - p.verificacion_desde!.getTime() < 7 * 86400_000) {
      const sig = await proximaCorrida(c, momento);
      await encolar(c, 'pago.intermedia', { id }, { ejecutarEn: sig, claveUnica: `pago.intermedia:${id}:${sig.toISOString()}` });
    }
  });
});

/** Conciliación diaria de las 02:00 (04:00 si cae en mantenimiento, S-49) contra el reporte del día anterior. */
registrarManejador('conciliacion.diaria', async (_p, ctx) => {
  const momento = ctx.ejecutarEn;
  const hoy = fechaSede(momento, ZONA);
  const sigFecha = sumarDias(hoy, 1);
  let sig = instanteSede(sigFecha, '02:00:00', ZONA);
  if (enMantenimiento(sig, ZONA)) sig = instanteSede(sigFecha, '04:00:00', ZONA);
  await encolar(pool, 'conciliacion.diaria', {}, { ejecutarEn: sig, claveUnica: `conciliacion.diaria:${sig.toISOString()}` });
  const fecha = sumarDias(hoy, -1);
  const reporte = await pasarela.reporte(fecha);
  if (!reporte) {
    await pool.query(`INSERT INTO alerta (tipo, clave, detalle, creada_en) VALUES ('conciliacion_sin_reporte', $1, '{}', $2) ON CONFLICT DO NOTHING`, [fecha, momento]);
    return;
  }
  const vistos = new Set<string>();
  for (const r of reporte) {
    vistos.add(r.referencia);
    await tx(async (c) => {
      const p = await uno<Pago>(c, 'SELECT * FROM pago WHERE referencia = $1 FOR UPDATE', [r.referencia]);
      const anotar = (tipo: string, detalle: object) =>
        c.query(`INSERT INTO conciliacion (fecha_reporte, referencia, tipo, detalle, creado_en) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [fecha, r.referencia, tipo, JSON.stringify(detalle), momento]);
      if (!p) {
        await anotar('Cobro sin pago registrado', { monto: r.monto });
        await c.query(`INSERT INTO alerta (tipo, clave, detalle, creada_en) VALUES ('conciliacion', $1, $2, $3) ON CONFLICT DO NOTHING`, [r.referencia, JSON.stringify({ tipo: 'Cobro sin pago registrado' }), momento]);
        return;
      }
      if (['Rechazado', 'En verificación', 'Anulado', 'Pendiente', 'En autenticación'].includes(p.estado)) {
        const antes = p.estado;
        await aplicarEstado(c, p, { id: r.id, referencia: r.referencia, estado: 'APPROVED', monto: r.monto, ultimos4: r.ultimos4, franquicia: '' }, momento);
        await anotar('Cobro sin cita', { antes, despues: p.estado, monto: r.monto });
        await c.query(`INSERT INTO alerta (tipo, clave, detalle, creada_en) VALUES ('conciliacion', $1, $2, $3) ON CONFLICT DO NOTHING`, [r.referencia, JSON.stringify({ tipo: 'Cobro sin cita' }), momento]);
      } else if (r.monto !== p.monto) {
        await anotar('Diferencia de monto', { registrado: p.monto, reportado: r.monto });
      }
    });
  }
  const aprobados = await q<{ referencia: string; monto: number }>(
    pool,
    `SELECT referencia, monto FROM pago WHERE estado IN ('Aprobado','Reembolso pendiente','Reembolsado','Reembolso fallido') AND (enviado_en AT TIME ZONE 'America/Bogota')::date = $1`,
    [fecha],
  );
  for (const a of aprobados)
    if (!vistos.has(a.referencia))
      await pool.query(`INSERT INTO conciliacion (fecha_reporte, referencia, tipo, detalle, creado_en) VALUES ($1,$2,'Pago sin cobro en la pasarela',$3,$4) ON CONFLICT DO NOTHING`, [fecha, a.referencia, JSON.stringify({ monto: a.monto }), momento]);
  // La corrida de las 02:00 también consulta los pagos que siguen en verificación (S-77)
  const pendientes = await q<{ id: string }>(pool, `SELECT id FROM pago WHERE estado = 'En verificación'`);
  for (const x of pendientes) await encolar(pool, 'pago.intermedia', { id: x.id }, { ejecutarEn: momento, claveUnica: `pago.intermedia:${x.id}:${momento.toISOString()}` });
});

// ---------------------------------------------------------------- API

function vistaPago(p: Pago, r?: Retencion) {
  return {
    id: p.id,
    estado: p.estado,
    mensaje: p.mensaje,
    referencia: p.referencia,
    ultimos4: p.ultimos4,
    monto: p.monto,
    retencionId: p.retencion_id,
    intentosRestantes: r ? Math.max(0, r.par09 - r.intentos_fallidos) : null,
    retencionActiva: r?.estado === 'activa',
  };
}

async function propio(c: Db, s: SesionActiva, id: string, accion: string): Promise<Pago> {
  const p = esUuid(id) ? await pagoBloqueado(c, id) : undefined;
  if (!p || p.paciente_id !== s.usuarioId) return denegar(s, accion, 'pago', id);
  return p;
}

@Controller()
export class PagosController {
  /**
   * Pagar la retención con el token de los campos alojados. El monto y el turno salen de la retención:
   * cualquier monto o turno que mande el cliente se ignora (EC-V2-03).
   */
  @Post('retenciones/:id/pagos')
  @HttpCode(200)
  async pagar(@Param('id') id: string, @Body() b: { token?: string; llave?: string }, @Req() req: Request) {
    const s = await exigirRol(req, ['paciente'], 'Pago de cita', 'retencion', id);
    if (typeof b?.token !== 'string' || !b.token) throw err.dato('Ingresa los datos de la tarjeta', 'TOKEN');
    const llave = typeof b.llave === 'string' && /^[\w-]{8,100}$/.test(b.llave) ? b.llave : uuid7();
    const pre = await tx(async (c) => {
      const r = esUuid(id) ? await uno<Retencion>(c, 'SELECT * FROM retencion WHERE id = $1 FOR UPDATE', [id]) : undefined;
      if (!r || r.paciente_id !== s.usuarioId) return denegar(s, 'Pago de cita', 'retencion', id);
      // La retención de una reprogramación no se paga: conserva el pago original (S-42)
      if (r.reprograma_cita_id) throw err.conflicto(T.conflicto, 'REPROGRAMACION');
      const repetido = await uno<Pago>(c, 'SELECT * FROM pago WHERE llave_idempotencia = $1', [llave]);
      if (repetido) {
        if (repetido.paciente_id !== s.usuarioId) return denegar(s, 'Pago de cita', 'pago', repetido.id);
        return { repetido, r };
      }
      const ahora = reloj.now();
      if (r.estado === 'activa') await vencerSiCorresponde(c, r, ahora);
      if (r.estado !== 'activa' || ahora.getTime() >= r.vence_base.getTime()) {
        // S-31 y EC-V2-25: el intento se rechaza sin llegar a la pasarela
        const otra = await uno<{ inicio: Date; zona: string }>(
          c,
          `SELECT t.inicio, s.zona_iana AS zona FROM retencion x JOIN turno t ON t.id = x.turno_id JOIN sede s ON s.id = t.sede_id
           WHERE x.paciente_id = $1 AND x.estado = 'activa' AND x.id <> $2`,
          [s.usuarioId, r.id],
        );
        if (otra) throw err.conflicto(T.reservaNoActiva(formatoHora(otra.inicio, otra.zona)), 'RESERVA_NO_ACTIVA');
        const actual = await uno<{ estado: string }>(c, 'SELECT estado FROM retencion WHERE id = $1', [r.id]);
        throw err.conflicto(actual?.estado === 'expirada' ? T.retencionVencida : T.reservaNoActivaSinOtra, 'RESERVA_NO_ACTIVA');
      }
      if (await pagoEnVuelo(c, r.id)) throw err.conflicto(T.pagoEnCurso, 'PAGO_EN_CURSO');
      const t = (await turnoDetalle(c, r.turno_id, true))!;
      if (t.estado === 'Bloqueado' || r.bloqueada_en || (await turnoCerrado(c, t))) {
        await c.query(`UPDATE retencion SET estado = 'liberada', terminada_en = $2, mensaje = $3 WHERE id = $1`, [r.id, ahora, T.horarioNoDisponibleSinCobro]);
        await liberarTurno(c, r.turno_id);
        await correoPaciente(c, r.paciente_id, T.asuntoPagoNoRealizado, T.horarioNoDisponibleSinCobro);
        return { error: { mensaje: T.horarioNoDisponibleSinCobro, cercanos: await turnosCercanos(c, t, ahora) } };
      }
      if (!(await pasarela.disponible())) {
        return { error: { mensaje: T.pagoNoDisponible(formatoHora(r.vence_base, t.zona)), codigo: 'PASARELA_NO_DISPONIBLE' } };
      }
      const n = (await uno<{ n: number }>(c, 'SELECT count(*)::int AS n FROM pago WHERE retencion_id = $1', [r.id]))!.n;
      const pagoId = uuid7(ahora.getTime());
      await c.query(
        `INSERT INTO pago (id, retencion_id, paciente_id, turno_id, sede_id, medico_id, especialidad_id, referencia, llave_idempotencia, intento_n, estado, monto, enviado_en, creado_en)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'Pendiente',$11,$12,$12)`,
        [pagoId, r.id, s.usuarioId, t.id, t.sede_id, t.medico_id, t.especialidad_id, `REF-${pagoId}`, llave, n + 1, r.monto, ahora],
      );
      return { pagoId, r, ahora };
    });
    if ('error' in pre && pre.error) throw err.conflicto(pre.error.mensaje, (pre.error as any).codigo ?? 'HORARIO_NO_DISPONIBLE', (pre.error as any).cercanos ? { cercanos: (pre.error as any).cercanos } : {});
    if ('repetido' in pre && pre.repetido) return vistaPago(pre.repetido, pre.r);
    const { pagoId, r, ahora } = pre as { pagoId: string; r: Retencion; ahora: Date };
    const pago0 = (await uno<Pago>(pool, 'SELECT * FROM pago WHERE id = $1', [pagoId]))!;
    const res = await pasarela.crear({ token: b.token, monto: r.monto, referencia: pago0.referencia, llave, fechaOperacion: fechaSede(ahora, ZONA) }, r.par07 * 1000);
    if (res.tipo === 'no_disponible') {
      await pool.query('DELETE FROM pago WHERE id = $1 AND estado = $2', [pagoId, 'Pendiente']);
      throw err.conflicto(T.pagoNoDisponible(formatoHora(r.vence_base, ZONA)), 'PASARELA_NO_DISPONIBLE');
    }
    return tx(async (c) => {
      const p = (await pagoBloqueado(c, pagoId))!;
      let momento = reloj.now();
      if (p.estado !== 'Pendiente') return vistaPago(p, await retencionDe(c, p));
      if (res.tipo === 'sin_respuesta') {
        // Con el reloj simulado congelado, el vencimiento ocurre en envío + PAR-07 (S-93)
        momento = new Date(Math.max(momento.getTime(), p.enviado_en.getTime() + r.par07 * 1000));
        await pasarAVerificacion(c, p, momento);
      } else {
        const t = res.tx;
        await c.query('UPDATE pago SET tx_id = $2, ultimos4 = $3, franquicia = $4 WHERE id = $1', [p.id, t.id || null, t.ultimos4 || null, t.franquicia || null]);
        Object.assign(p, { tx_id: t.id || null, ultimos4: t.ultimos4 || null });
        if (t.estado === 'PENDING' && t.urlDesafio) {
          await cambiar(c, p, 'En autenticación', { desafio_desde: momento }, momento);
          const vence = new Date(momento.getTime() + r.par31 * 60_000);
          await encolar(c, 'pago.desafio', { id: p.id }, { ejecutarEn: vence, claveUnica: `pago.desafio:${p.id}` });
          const retorno = `/reserva/${r.id}?pago=${p.id}`;
          return { ...vistaPago(p, r), urlDesafio: `/banco${t.urlDesafio}?retorno=${encodeURIComponent(retorno)}` };
        }
        if (t.estado === 'PENDING') {
          await encolar(c, 'pago.timeout', { id: p.id }, { ejecutarEn: new Date(p.enviado_en.getTime() + r.par07 * 1000), claveUnica: `pago.timeout:${p.id}` });
        } else await aplicarEstado(c, p, t, momento);
      }
      const r2 = await retencionDe(c, p);
      const cita = p.cita_id ? await uno<{ codigo: string }>(c, 'SELECT codigo FROM cita WHERE id = $1', [p.cita_id]) : undefined;
      return { ...vistaPago(p, r2), cita: cita?.codigo ?? null };
    });
  }

  /** Regreso del desafío 3-D Secure: se consulta el estado real por referencia (HU-5.4). */
  @Post('pagos/:id/regreso')
  @HttpCode(200)
  async regreso(@Param('id') id: string, @Req() req: Request) {
    const s = await exigirRol(req, ['paciente'], 'Regreso de 3-D Secure', 'pago', id);
    const p0 = await tx((c) => propio(c, s, id, 'Regreso de 3-D Secure'));
    const t = p0.estado === 'En autenticación' ? await pasarela.consultar(p0.tx_id ?? p0.referencia) : null;
    return tx(async (c) => {
      const p = (await pagoBloqueado(c, id))!;
      const momento = reloj.now();
      if (p.estado === 'En autenticación' && !p.regreso_en) {
        if (t && t !== 'no_existe' && t.estado !== 'PENDING') await aplicarEstado(c, p, t, momento);
        else {
          // Autenticado en el banco, el cobro sigue pendiente en la pasarela: En autenticación → Pendiente (TC-5.4-06)
          await cambiar(c, p, 'Pendiente', { regreso_en: momento }, momento);
          const r = await retencionDe(c, p);
          await encolar(c, 'pago.timeout', { id: p.id }, { ejecutarEn: new Date(momento.getTime() + (r?.par07 ?? 10) * 1000), claveUnica: `pago.timeout:${p.id}:regreso` });
        }
      }
      const cita = p.cita_id ? await uno<{ codigo: string }>(c, 'SELECT codigo FROM cita WHERE id = $1', [p.cita_id]) : undefined;
      return { ...vistaPago(p, await retencionDe(c, p)), cita: cita?.codigo ?? null };
    });
  }

  @Get('pagos/:id')
  async ver(@Param('id') id: string, @Req() req: Request) {
    const s = await exigirRol(req, ['paciente'], 'Consulta de pago', 'pago', id);
    return tx(async (c) => {
      const p = await propio(c, s, id, 'Consulta de pago');
      const cita = p.cita_id ? await uno<{ codigo: string }>(c, 'SELECT codigo FROM cita WHERE id = $1', [p.cita_id]) : undefined;
      return { ...vistaPago(p, await retencionDe(c, p)), cita: cita?.codigo ?? null };
    });
  }

  /**
   * Webhook de la pasarela (S-78): firma válida, marca de tiempo de la entrega con antigüedad ≤ PAR-29
   * e identificador de evento no procesado antes.
   */
  @Post('pasarela/webhook')
  @HttpCode(200)
  async webhook(@Body() evento: any, @Headers('x-firma') firma: string, @Headers('x-marca-tiempo') marca: string) {
    const ahora = reloj.now();
    const hashCuerpo = sha256(JSON.stringify(evento ?? {}));
    const idEvento = String(evento?.id ?? '');
    if (!pasarela.firmaValida(evento, marca, firma)) {
      await pool.query(`INSERT INTO alerta (tipo, clave, detalle, creada_en) VALUES ('seguridad_webhook', $1, $2, $3) ON CONFLICT DO NOTHING`, [
        `${idEvento || 'sin-id'}:${hashCuerpo.slice(0, 16)}`,
        JSON.stringify({ motivo: 'firma inválida' }),
        ahora,
      ]);
      log.warn('webhook_firma_invalida', { evento: idEvento });
      throw err.sesion('Firma inválida', 'FIRMA_INVALIDA');
    }
    const { valores: pv } = await parametrosVigentes(pool);
    const marcaMs = Number(marca) * 1000;
    const datos = evento?.datos ?? {};
    const referencia = String(datos.referencia ?? '');
    if (!Number.isFinite(marcaMs) || ahora.getTime() - marcaMs > (pv['PAR-29'] as number) * 60_000) {
      await pool.query(`INSERT INTO monitoreo (tipo, detalle, creado_en) VALUES ('webhook tardío', $1, $2)`, [JSON.stringify({ evento: idEvento, referencia }), ahora]);
      await pool.query(
        `INSERT INTO evento_pasarela (id_evento, firma_ok, marca_tiempo, payload_hash, recibido_en, resultado) VALUES ($1,true,$2,$3,$4,'descartado: antiguo') ON CONFLICT DO NOTHING`,
        [idEvento, Number.isFinite(marcaMs) ? new Date(marcaMs) : null, hashCuerpo, ahora],
      );
      // Se consulta de inmediato el estado real por referencia
      const p0 = await uno<Pago>(pool, 'SELECT * FROM pago WHERE referencia = $1', [referencia]);
      if (p0) {
        const t = await pasarela.consultar(p0.tx_id ?? p0.referencia);
        if (t) await tx(async (c) => aplicarEstado(c, (await pagoBloqueado(c, p0.id))!, t, reloj.now()));
      }
      return { resultado: 'descartado', motivo: 'antiguo' };
    }
    return tx(async (c) => {
      const nuevo = await c.query(
        `INSERT INTO evento_pasarela (id_evento, firma_ok, marca_tiempo, payload_hash, recibido_en, resultado) VALUES ($1,true,$2,$3,$4,'aplicado') ON CONFLICT DO NOTHING`,
        [idEvento, new Date(marcaMs), hashCuerpo, ahora],
      );
      if (!nuevo.rowCount) return { resultado: 'duplicado' };
      const p = await uno<Pago>(c, 'SELECT * FROM pago WHERE referencia = $1 FOR UPDATE', [referencia]);
      if (!p) return { resultado: 'sin_pago' };
      await aplicarEstado(c, p, { id: String(datos.id ?? ''), referencia, estado: datos.estado, monto: Number(datos.monto), ultimos4: '', franquicia: '' }, ahora);
      return { resultado: 'aplicado', estado: p.estado };
    });
  }
}

