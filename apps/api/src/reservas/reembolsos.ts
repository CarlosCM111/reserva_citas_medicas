/**
 * HU-6.4 Procesar reembolsos (RF-010, RF-011, RNF-007, RF-016, S-15, S-51, S-63, S-82, PAR-12, PAR-13).
 * Siempre sobre la transacción original, con llave de idempotencia, por un monto que nunca supera lo cobrado.
 * Reintentos con el valor por defecto a 1 h, 24 h y 72 h; cada reintento adicional, 48 h después del anterior.
 */
import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { fechaSede, sumarDiasHabiles } from '@medireserva/dominio';
import { formatoCOP, formatoFecha, RESULTADO, T } from '@medireserva/mensajes';
import { Db, pool, q, tx, uno } from '../infra/db';
import { reloj } from '../infra/reloj';
import { err } from '../infra/errores';
import { parametrosVigentes } from '../infra/parametros';
import { auditar } from '../infra/auditoria';
import { actor, denegar, exigirRol } from '../infra/sesion';
import { esUuid, uuid7 } from '../infra/util';
import { encolar, registrarManejador } from '../infra/trabajos';
import { encolarCorreo, enlaceWeb } from '../infra/notificador';
import { pasarela } from '../infra/pasarela';

const ESPERAS_H = [1, 24, 72];

/**
 * AC-6.4-03: el destino del reembolso no se acepta en ninguna petición. Si llega una tarjeta o cuenta, se ignora
 * y el intento queda auditado sin guardar el dato (solo qué campos llegaron).
 */
const CAMPOS_DESTINO = ['destino', 'tarjeta', 'cuenta', 'numero', 'pan', 'iban'];
export async function auditarDestinoIgnorado(a: { usuarioId?: string | null; rol?: string; ip?: string | null }, cuerpo: unknown, entidad: string, entidadId: string) {
  const campos = Object.keys((cuerpo as Record<string, unknown>) ?? {}).filter((k) => CAMPOS_DESTINO.includes(k.toLowerCase()));
  if (!campos.length) return;
  await auditar(a as any, { accion: 'Intento de cambiar el destino del reembolso', entidad, entidadId, detalle: { campos, regla: 'se reembolsa a la transacción original' }, resultado: RESULTADO.rechazado });
}
const ZONA = 'America/Bogota';

function fechaTexto(iso: string) {
  const [a, m, d] = iso.split('-');
  return `${d}/${m}/${a}`;
}

/** Fecha máxima: PAR-12 días hábiles (lunes a viernes sin festivos nacionales, S-51). */
export async function fechaMaximaReembolso(db: Db, desde: Date): Promise<string> {
  const { valores: p } = await parametrosVigentes(db);
  const festivos = (await q<{ fecha: string }>(db, 'SELECT fecha FROM festivo')).map((f) => f.fecha);
  return sumarDiasHabiles(fechaSede(desde, ZONA), p['PAR-12'] as number, festivos);
}

async function avisar(c: Db, pacienteId: string, asunto: string, texto: string) {
  const u = await uno<{ correo: string; nombres: string }>(c, 'SELECT correo, nombres FROM usuario WHERE id = $1', [pacienteId]);
  if (u) await encolarCorreo(c, { para: u.correo, asunto, texto: `Hola ${u.nombres.split(' ')[0]}:\n\n${texto}\n\nMis citas: ${enlaceWeb('/mis-citas')}` });
}

/**
 * Inicia un reembolso (una sola vez por pago y motivo). El monto se limita a lo cobrado (S-82).
 * El paciente recibe el aviso con la fecha máxima (S-63).
 */
export async function iniciarReembolso(
  c: Db,
  pago: { id: string; paciente_id: string; monto: number; estado: string },
  motivo: string,
  monto: number,
  aviso: string,
  momento = reloj.now(),
): Promise<string | null> {
  const valor = Math.min(Math.round(monto), pago.monto);
  if (!(valor > 0)) throw err.dato('El monto del reembolso debe ser mayor que 0', 'MONTO');
  const fecha = await fechaMaximaReembolso(c, momento);
  const id = uuid7(momento.getTime());
  const r = await c.query(
    `INSERT INTO reembolso (id, pago_id, motivo, monto, llave_idempotencia, estado, fecha_maxima, creado_en)
     VALUES ($1,$2,$3,$4,$5,'Reembolso pendiente',$6,$7) ON CONFLICT (pago_id, motivo) DO NOTHING`,
    [id, pago.id, motivo, valor, `reemb-${pago.id}-${motivo}`, fecha, momento],
  );
  if (!r.rowCount) return null;
  await c.query(
    `UPDATE pago SET estado = 'Reembolso pendiente', historial = historial || jsonb_build_array(jsonb_build_object('de', estado, 'a', 'Reembolso pendiente', 'en', $2::timestamptz)) WHERE id = $1`,
    [pago.id, momento],
  );
  pago.estado = 'Reembolso pendiente';
  await avisar(c, pago.paciente_id, T.asuntoDevolucion, `${aviso}\n${T.devolucionFechaMaxima(formatoCOP(valor), fechaTexto(fecha))}`);
  await encolar(c, 'reembolso.ejecutar', { id }, { ejecutarEn: momento, claveUnica: `reembolso.ejecutar:${id}:0` });
  return id;
}

interface Reembolso {
  id: string;
  pago_id: string;
  monto: number;
  llave_idempotencia: string;
  estado: string;
  intentos: number;
  fecha_maxima: string;
}

registrarManejador('reembolso.ejecutar', async ({ id }: { id: string }, ctx) => {
  const r0 = await uno<Reembolso & { tx_id: string | null; pago_monto: number }>(
    pool,
    `SELECT r.*, p.tx_id, p.monto AS pago_monto FROM reembolso r JOIN pago p ON p.id = r.pago_id WHERE r.id = $1`,
    [id],
  );
  if (!r0 || r0.estado !== 'Reembolso pendiente') return;
  // Destino fijo: la transacción original; el monto nunca supera lo cobrado
  const ok = !!r0.tx_id && (await pasarela.reembolsar(r0.tx_id, Math.min(r0.monto, r0.pago_monto), r0.llave_idempotencia));
  const momento = ctx.ejecutarEn;
  await tx(async (c) => {
    const r = await uno<Reembolso>(c, 'SELECT * FROM reembolso WHERE id = $1 FOR UPDATE', [id]);
    if (!r || r.estado !== 'Reembolso pendiente') return;
    const pago = (await uno<{ id: string; paciente_id: string; ultimos4: string | null }>(c, 'SELECT id, paciente_id, ultimos4 FROM pago WHERE id = $1', [r.pago_id]))!;
    const intentos = r.intentos + 1;
    const { valores: pv } = await parametrosVigentes(c);
    if (ok) {
      await c.query(`UPDATE reembolso SET estado = 'Reembolsado', intentos = $2, completado_en = $3 WHERE id = $1`, [id, intentos, momento]);
      await c.query(`UPDATE pago SET estado = 'Reembolsado' WHERE id = $1`, [pago.id]);
      await avisar(c, pago.paciente_id, T.asuntoDevolucion, T.devolvimos(formatoCOP(r.monto), pago.ultimos4 ?? '', pv['PAR-12'] as number));
      await auditar({ rol: 'sistema' }, { accion: 'Reembolso completado', entidad: 'reembolso', entidadId: id, despues: { monto: r.monto }, resultado: RESULTADO.exito }, c);
      return;
    }
    const maxReintentos = pv['PAR-13'] as number;
    if (intentos > maxReintentos) {
      await c.query(`UPDATE reembolso SET estado = 'Reembolso fallido', intentos = $2 WHERE id = $1`, [id, intentos]);
      await c.query(`UPDATE pago SET estado = 'Reembolso fallido' WHERE id = $1`, [pago.id]);
      await c.query(`INSERT INTO alerta (tipo, clave, detalle, creada_en) VALUES ('reembolso_fallido', $1, $2, $3) ON CONFLICT DO NOTHING`, [id, JSON.stringify({ monto: r.monto }), momento]);
      await avisar(c, pago.paciente_id, T.asuntoDevolucion, T.devolucionFallida);
      await auditar({ rol: 'sistema' }, { accion: 'Reembolso fallido', entidad: 'reembolso', entidadId: id, resultado: RESULTADO.rechazado }, c);
      return;
    }
    // Reintento n (1, 2, 3...) a 1 h, 24 h y 72 h del intento inicial; los siguientes, 48 h después del anterior
    const inicial = (await uno<{ creado_en: Date }>(c, 'SELECT creado_en FROM reembolso WHERE id = $1', [id]))!.creado_en;
    const prox =
      intentos <= ESPERAS_H.length
        ? new Date(inicial.getTime() + ESPERAS_H[intentos - 1] * 3600_000)
        : new Date(momento.getTime() + 48 * 3600_000);
    await c.query(`UPDATE reembolso SET intentos = $2, proxima_ejecucion = $3 WHERE id = $1`, [id, intentos, prox]);
    await encolar(c, 'reembolso.ejecutar', { id }, { ejecutarEn: prox, claveUnica: `reembolso.ejecutar:${id}:${intentos}` });
    // TC-5.5-20: tras el primer intento fallido el paciente sabe que la devolución sigue en curso
    if (intentos === 1) await avisar(c, pago.paciente_id, T.asuntoDevolucion, T.procesandoDevolucion(formatoCOP(r.monto)));
  });
});

@Controller()
export class ReembolsosController {
  /** Bandeja "Reembolsos pendientes de gestión manual" (solo Administrador general). */
  @Get('admin/reembolsos')
  async bandeja(@Req() req: Request) {
    await exigirRol(req, ['admin_general'], 'Consulta de reembolsos manuales');
    const filas = await q(
      pool,
      `SELECT r.id, r.monto, r.estado, r.intentos, r.fecha_maxima, r.creado_en, p.referencia, p.ultimos4, c.codigo, u.nombres || ' ' || u.apellidos AS paciente
       FROM reembolso r JOIN pago p ON p.id = r.pago_id LEFT JOIN cita c ON c.id = p.cita_id JOIN usuario u ON u.id = p.paciente_id
       WHERE r.estado = 'Reembolso fallido' ORDER BY r.creado_en`,
    );
    return { titulo: 'Reembolsos pendientes de gestión manual', casos: filas.map((f: any) => ({ ...f, montoTexto: formatoCOP(f.monto), fechaMaxima: fechaTexto(f.fecha_maxima) })) };
  }

  /** Registro de un reembolso manual con soporte; el destino del dinero no se recibe ni se guarda aquí. */
  @Post('admin/reembolsos/:id/manual')
  @HttpCode(200)
  async manual(@Param('id') id: string, @Body() b: { soporte?: string }, @Req() req: Request) {
    const s = await exigirRol(req, ['admin_general'], 'Reembolso manual', 'reembolso', id);
    await auditarDestinoIgnorado(actor(s), b, 'reembolso', id);
    const soporte = String(b?.soporte ?? '').trim();
    if (!soporte) throw err.dato('Adjunta el soporte de la transferencia', 'SOPORTE');
    if (!esUuid(id)) return denegar(s, 'Reembolso manual', 'reembolso', id);
    return tx(async (c) => {
      const r = await uno<Reembolso>(c, 'SELECT * FROM reembolso WHERE id = $1 FOR UPDATE', [id]);
      if (!r) return denegar(s, 'Reembolso manual', 'reembolso', id);
      if (r.estado !== 'Reembolso fallido') throw err.conflicto('Este reembolso no está en gestión manual', 'ESTADO');
      const ahora = reloj.now();
      await c.query(`UPDATE reembolso SET estado = 'Reembolsado', manual = true, soporte = $2, completado_en = $3 WHERE id = $1`, [id, soporte.slice(0, 200), ahora]);
      await c.query(`UPDATE pago SET estado = 'Reembolsado' WHERE id = $1`, [r.pago_id]);
      await auditar(actor(s), { accion: 'Reembolso manual', entidad: 'reembolso', entidadId: id, despues: { estado: 'Reembolsado', anotacion: T.reembolsoManual, soporte: soporte.slice(0, 200) }, resultado: RESULTADO.exito }, c);
      return { estado: 'Reembolsado', anotacion: T.reembolsoManual };
    });
  }
}

export { formatoFecha };
