/**
 * HU-1.7 Verificar el celular con resiliencia y anti-fraude (RF-008, RNF-016, RNF-013, PAR-27, PAR-32).
 */
import { Body, Controller, Get, HttpCode, Post, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import { fechaSede, normalizarCelular, partesEnZona } from '@medireserva/dominio';
import { formatoCelular, msg, RESULTADO, T } from '@medireserva/mensajes';
import { pool, q, tx, uno } from '../infra/db';
import { reloj } from '../infra/reloj';
import { err } from '../infra/errores';
import { parametrosVigentes } from '../infra/parametros';
import { verificador } from '../infra/puertos';
import { encolarCorreo } from '../infra/notificador';
import { auditar } from '../infra/auditoria';
import { actor, sesion } from '../infra/sesion';
import { codigoSeisDigitos, sha256, uuid7 } from '../infra/util';
import { config } from '../config';

const ZONA = config.zonaPorDefecto;

async function smsSinVerificar(numero: string, usuarioId: string): Promise<number> {
  const r = await uno<{ n: number }>(
    pool,
    `SELECT count(*)::int AS n FROM codigo_celular WHERE usuario_id = $1 AND numero = $2 AND canal = 'sms' AND usado_en IS NULL`,
    [usuarioId, numero],
  );
  return r?.n ?? 0;
}

async function enviadosHoy(numero: string, dia: string): Promise<number> {
  const r = await uno<{ n: number }>(pool, `SELECT count(*)::int AS n FROM envio_codigo WHERE numero = $1 AND dia_sede = $2 AND exito`, [numero, dia]);
  return r?.n ?? 0;
}

/** Activa la cuenta con el celular "sin verificar" cuando SMS y voz no están disponibles (S-70). */
async function activarSinVerificar(usuarioId: string, ip: string) {
  await pool.query(`UPDATE usuario SET estado_celular = 'sin_verificar' WHERE id = $1 AND estado_celular = 'pendiente'`, [usuarioId]);
  await auditar({ usuarioId, rol: 'paciente', ip }, { accion: 'Activación con celular sin verificar', entidad: 'usuario', entidadId: usuarioId, resultado: RESULTADO.exito });
}

/** Alerta de bombeo: códigos de la hora > 3 × promedio de esa hora en las 4 semanas anteriores (PAR-32). */
async function revisarBombeo(ahora: Date) {
  const p = partesEnZona(ahora, ZONA);
  const dia = fechaSede(ahora, ZONA);
  const actual = await uno<{ n: number }>(pool, `SELECT count(*)::int AS n FROM envio_codigo WHERE dia_sede = $1 AND hora_sede = $2 AND exito`, [dia, p.hora]);
  const hist = await uno<{ n: number }>(
    pool,
    `SELECT count(*)::int AS n FROM envio_codigo WHERE hora_sede = $2 AND dia_sede >= ($1::date - 28) AND dia_sede < $1::date AND exito`,
    [dia, p.hora],
  );
  const promedio = (hist?.n ?? 0) / 28;
  if (promedio > 0 && (actual?.n ?? 0) > 3 * promedio) {
    const r = await q(
      pool,
      `INSERT INTO alerta (tipo, clave, detalle, creada_en) VALUES ('bombeo_sms', $1, $2, $3) ON CONFLICT DO NOTHING RETURNING id`,
      [`${dia}T${p.hora}`, JSON.stringify({ codigosHora: actual?.n, promedio }), ahora],
    );
    if (r.length) {
      const admins = await q<{ correo: string }>(pool, `SELECT correo FROM usuario WHERE rol = 'admin_general' AND activo`);
      for (const a of admins) {
        await encolarCorreo(pool, {
          para: a.correo,
          asunto: 'Alerta: volumen anormal de códigos de verificación',
          texto: `Se enviaron ${actual?.n} códigos en la hora ${p.hora}:00 del ${dia}, más de 3 veces el promedio de las 4 semanas anteriores (${promedio.toFixed(1)}).`,
        });
      }
    }
  }
}

@Controller('celular')
export class CelularController {
  /** Estado del paso "Verifica tu celular". */
  @Get()
  async estado(@Req() req: Request) {
    const s = await sesion(req);
    const u = await uno<{ celular_e164: string; estado_celular: string }>(pool, 'SELECT celular_e164, estado_celular FROM usuario WHERE id = $1', [s.usuarioId]);
    const smsDisponible = await verificador.disponible('sms');
    const vozDisponible = await verificador.disponible('voz');
    let mensaje: string | null = null;
    if (u!.estado_celular !== 'verificado' && !smsDisponible && !vozDisponible) {
      await activarSinVerificar(s.usuarioId, s.ip);
      mensaje = T.proveedorCaido;
    }
    const p = (await parametrosVigentes(pool)).valores;
    const smsEnviados = await smsSinVerificar(u!.celular_e164, s.usuarioId);
    const est = (await uno<{ estado_celular: string }>(pool, 'SELECT estado_celular FROM usuario WHERE id = $1', [s.usuarioId]))!.estado_celular;
    return {
      celular: formatoCelular(u!.celular_e164),
      celularE164: u!.celular_e164,
      estado: est,
      estadoTexto: est === 'sin_verificar' ? T.sinVerificar : est,
      smsEnviados,
      ofrecerLlamada: smsEnviados >= (p['PAR-32sms'] as number) || !smsDisponible,
      proveedorDisponible: smsDisponible || vozDisponible,
      mensaje,
    };
  }

  /** Corregir el número antes de pedir el código (TC-1.7-08, TC-1.2-10). */
  @Put()
  async cambiar(@Body() b: { celular?: string }, @Req() req: Request) {
    const s = await sesion(req);
    const numero = normalizarCelular(String(b?.celular ?? ''));
    if (!numero) throw err.dato(T.celularInvalido, 'CELULAR_INVALIDO');
    const u = await uno<{ celular_e164: string; estado_celular: string }>(pool, 'SELECT celular_e164, estado_celular FROM usuario WHERE id = $1', [s.usuarioId]);
    if (u!.estado_celular === 'verificado') {
      if (u!.celular_e164 === numero) throw err.dato(msg('MSG-30'), 'MISMO_NUMERO');
      throw err.conflicto('Para cambiar un celular verificado usa "Mi cuenta"', 'CELULAR_VERIFICADO');
    }
    await tx(async (c) => {
      await c.query('UPDATE usuario SET celular_e164 = $2 WHERE id = $1', [s.usuarioId, numero]);
      await c.query('UPDATE codigo_celular SET invalidado_en = $2 WHERE usuario_id = $1 AND usado_en IS NULL AND invalidado_en IS NULL', [s.usuarioId, reloj.now()]);
      await auditar(actor(s), { accion: 'Corrección de celular', entidad: 'usuario', entidadId: s.usuarioId, antes: { celular: u!.celular_e164 }, despues: { celular: numero }, resultado: RESULTADO.exito }, c);
    });
    return { celular: formatoCelular(numero), celularE164: numero };
  }

  /** Pedir un código por SMS o por llamada (PAR-27, PAR-32, S-108). */
  @Post('codigo')
  @HttpCode(200)
  async pedir(@Body() b: { canal?: 'sms' | 'voz'; celular?: string }, @Req() req: Request) {
    const s = await sesion(req);
    const canal = b?.canal === 'voz' ? 'voz' : 'sms';
    const u = await uno<{ celular_e164: string; estado_celular: string }>(pool, 'SELECT celular_e164, estado_celular FROM usuario WHERE id = $1', [s.usuarioId]);
    let numero = u!.celular_e164;
    if (b?.celular !== undefined) {
      const n = normalizarCelular(String(b.celular));
      if (!n) throw err.dato(T.celularInvalido, 'CELULAR_INVALIDO');
      // HU-1.6 (S-110): el mismo número en otro formato no envía código ni consume PAR-32
      if (n === numero && u!.estado_celular === 'verificado') throw err.dato(msg('MSG-30'), 'MISMO_NUMERO');
      if (n !== numero && u!.estado_celular !== 'verificado') {
        await pool.query('UPDATE usuario SET celular_e164 = $2 WHERE id = $1', [s.usuarioId, n]);
        await pool.query('UPDATE codigo_celular SET invalidado_en = $2 WHERE usuario_id = $1 AND usado_en IS NULL AND invalidado_en IS NULL', [s.usuarioId, reloj.now()]);
      }
      numero = n;
    }
    if (!normalizarCelular(numero)) throw err.dato(T.celularInvalido, 'CELULAR_INVALIDO');
    const { valores: p } = await parametrosVigentes(pool);
    const ahora = reloj.now();

    // Reenvío tras PAR-27 (reenvío) segundos desde el último código
    const ultimo = await uno<{ creado_en: Date }>(pool, 'SELECT creado_en FROM codigo_celular WHERE usuario_id = $1 ORDER BY creado_en DESC LIMIT 1', [s.usuarioId]);
    if (ultimo) {
      const restante = Math.ceil(((p['PAR-27reenvio'] as number) * 1000 - (ahora.getTime() - ultimo.creado_en.getTime())) / 1000);
      if (restante > 0) throw err.limite(T.esperaReenvio(restante), 'ESPERA_REENVIO');
    }
    // Máximo diario por número E.164 y día calendario de la sede (S-108)
    const dia = fechaSede(ahora, ZONA);
    if ((await enviadosHoy(numero, dia)) >= (p['PAR-32dia'] as number)) throw err.limite(T.maximoCodigos, 'MAXIMO_CODIGOS');
    if (canal === 'voz') {
      const sms = await smsSinVerificar(numero, s.usuarioId);
      const smsFallido = await uno<{ n: number }>(pool, `SELECT count(*)::int AS n FROM envio_codigo WHERE numero = $1 AND canal = 'sms' AND NOT exito AND enviado_en > $2`, [numero, new Date(ahora.getTime() - (p['PAR-27vigencia'] as number) * 60_000)]);
      if (sms < (p['PAR-32sms'] as number) && !(smsFallido?.n) && (await verificador.disponible('sms'))) {
        throw err.dato('Primero pide el código por SMS', 'VOZ_NO_DISPONIBLE');
      }
    }

    const codigo = codigoSeisDigitos();
    const resultado = await verificador.enviarCodigo(canal, numero, codigo);
    const ahoraEnvio = reloj.now();
    if (resultado === 'fallo') {
      await pool.query(`INSERT INTO envio_codigo (numero, canal, dia_sede, hora_sede, enviado_en, exito) VALUES ($1,$2,$3,$4,$5,false)`, [numero, canal, dia, partesEnZona(ahora, ZONA).hora, ahora]);
      const otro = canal === 'sms' ? 'voz' : 'sms';
      if (!(await verificador.disponible(otro))) {
        await activarSinVerificar(s.usuarioId, s.ip);
        return { enviado: false, mensaje: T.proveedorCaido, estado: 'sin_verificar' };
      }
      return canal === 'sms'
        ? { enviado: false, ofrecerLlamada: true, mensaje: T.codigoPorLlamada }
        : { enviado: false, mensaje: 'No pudimos llamarte. Pide el código por SMS' };
    }
    await tx(async (c) => {
      await c.query('UPDATE codigo_celular SET invalidado_en = $2 WHERE usuario_id = $1 AND usado_en IS NULL AND invalidado_en IS NULL', [s.usuarioId, ahoraEnvio]);
      await c.query(
        `INSERT INTO codigo_celular (id, usuario_id, numero, canal, codigo_hash, creado_en, vence_en, intentos_max) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [uuid7(), s.usuarioId, numero, canal, sha256(`${s.usuarioId}:${codigo}`), ahora, new Date(ahora.getTime() + (p['PAR-27vigencia'] as number) * 60_000), p['PAR-27intentos']],
      );
      await c.query(`INSERT INTO envio_codigo (numero, canal, dia_sede, hora_sede, enviado_en) VALUES ($1,$2,$3,$4,$5)`, [numero, canal, dia, partesEnZona(ahora, ZONA).hora, ahora]);
    });
    await revisarBombeo(ahora);
    const enviados = await enviadosHoy(numero, dia);
    return { enviado: true, canal, celular: formatoCelular(numero), codigosHoy: enviados, ofrecerLlamada: (await smsSinVerificar(numero, s.usuarioId)) >= (p['PAR-32sms'] as number) };
  }

  /** Ingresar el código (PAR-27: vigencia e intentos congelados en el código). */
  @Post('verificar')
  @HttpCode(200)
  async verificar(@Body() b: { codigo?: string }, @Req() req: Request) {
    const s = await sesion(req);
    const ahora = reloj.now();
    const c0 = await uno<{ id: string; numero: string; codigo_hash: string; vence_en: Date; intentos: number; intentos_max: number }>(
      pool,
      `SELECT id, numero, codigo_hash, vence_en, intentos, intentos_max FROM codigo_celular
       WHERE usuario_id = $1 AND usado_en IS NULL AND invalidado_en IS NULL ORDER BY creado_en DESC LIMIT 1`,
      [s.usuarioId],
    );
    if (!c0) throw err.dato(T.codigoInvalido, 'CODIGO_INVALIDO');
    if (ahora.getTime() >= c0.vence_en.getTime()) throw err.dato(T.codigoVencido, 'CODIGO_VENCIDO');
    if (sha256(`${s.usuarioId}:${String(b?.codigo ?? '')}`) !== c0.codigo_hash) {
      const intentos = c0.intentos + 1;
      const invalidar = intentos >= c0.intentos_max;
      await pool.query('UPDATE codigo_celular SET intentos = $2, invalidado_en = $3 WHERE id = $1', [c0.id, intentos, invalidar ? ahora : null]);
      throw err.dato(invalidar ? T.codigoInvalido : T.codigoIncorrecto, invalidar ? 'CODIGO_INVALIDADO' : 'CODIGO_INCORRECTO');
    }
    await tx(async (c) => {
      const antes = await uno<{ celular_e164: string; estado_celular: string }>(c, 'SELECT celular_e164, estado_celular FROM usuario WHERE id = $1 FOR UPDATE', [s.usuarioId]);
      await c.query('UPDATE codigo_celular SET usado_en = $2 WHERE id = $1', [c0.id, ahora]);
      await c.query(`UPDATE usuario SET estado_celular = 'verificado', celular_e164 = $2 WHERE id = $1`, [s.usuarioId, c0.numero]);
      const cambio = antes?.estado_celular === 'verificado' && antes.celular_e164 !== c0.numero;
      await auditar(actor(s), { accion: cambio ? 'Cambio de celular' : 'Verificación de celular', entidad: 'usuario', entidadId: s.usuarioId, antes, despues: { celular_e164: c0.numero, estado_celular: 'verificado' }, resultado: RESULTADO.exito }, c);
    });
    return { verificado: true, estadoCuenta: 'Activa', siguiente: '/mis-citas', celular: formatoCelular(c0.numero) };
  }
}
