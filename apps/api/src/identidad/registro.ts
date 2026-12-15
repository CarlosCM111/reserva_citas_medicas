/**
 * HU-1.1 Registrar cuenta de paciente (RF-008, RF-017, RNF-003, RNF-008).
 * Anti-enumeración (S-38, S-69, S-99): misma respuesta, mismo código y trabajo equivalente
 * (hash Argon2id y correo encolado) exista o no el documento o el correo.
 */
import { Body, Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { hash } from '@node-rs/argon2';
import {
  correoValido,
  documentoCanonico,
  documentoValido,
  EDAD_MINIMA,
  edadCumplida,
  esTipoDocumento,
  fechaIsoValida,
  fechaSede,
  normalizarCelular,
  normalizarCorreo,
  validarClave,
  validarNombre,
} from '@medireserva/dominio';
import { msg, RESULTADO, T } from '@medireserva/mensajes';
import { pool, q, tx, uno } from '../infra/db';
import { reloj } from '../infra/reloj';
import { err } from '../infra/errores';
import { par } from '../infra/parametros';
import { redis, superaLimitePorMinuto } from '../infra/redis';
import { clavesComprometidas } from '../infra/puertos';
import { encolarCorreo, enlaceWeb } from '../infra/notificador';
import { sha256, tokenAleatorio, uuid7 } from '../infra/util';
import { auditar } from '../infra/auditoria';
import { crearSesion, ipDe, ponerCookie } from '../infra/sesion';
import { config } from '../config';
import { ipDeSede } from '../catalogo/ips';

export const OPCIONES_ARGON = { memoryCost: 19456, timeCost: 2, parallelism: 1 };

interface CuerpoRegistro {
  tipoDocumento?: string;
  documento?: string;
  nombres?: string;
  apellidos?: string;
  nacimiento?: string;
  correo?: string;
  celular?: string;
  clave?: string;
  aceptaPolitica?: boolean;
  versionPolitica?: string;
}

const VIGENCIA_ENLACE_MS = 24 * 3600 * 1000;

function mensajeNombre(e: string): string {
  if (e === 'largo') return msg('MSG-02');
  if (e === 'sinLetra') return T.nombreSinLetra;
  if (e === 'vacio') return T.nombreSinLetra;
  return T.nombreCaracteres;
}

/** Valida el formulario y devuelve el primer error y el mapa de errores por campo. */
export async function validarRegistro(b: CuerpoRegistro) {
  const errores: Record<string, string> = {};
  if (!esTipoDocumento(b.tipoDocumento)) errores.tipoDocumento = msg('MSG-01');
  else if (typeof b.documento !== 'string' || !documentoValido(b.tipoDocumento, b.documento)) errores.documento = 'Ingresa un número de documento válido';
  const n = validarNombre(b.nombres);
  if (!n.ok) errores.nombres = mensajeNombre(n.error);
  const a = validarNombre(b.apellidos);
  if (!a.ok) errores.apellidos = mensajeNombre(a.error);
  if (!fechaIsoValida(b.nacimiento)) errores.nacimiento = 'Ingresa una fecha de nacimiento válida';
  else if (edadCumplida(b.nacimiento, fechaSede(reloj.now(), config.zonaPorDefecto)) < EDAD_MINIMA) errores.nacimiento = T.menorEdad;
  if (!correoValido(b.correo)) errores.correo = T.correoInvalido;
  const celular = normalizarCelular(b.celular ?? '');
  if (!celular) errores.celular = T.celularInvalido;
  const ec = validarClave(b.clave);
  if (ec === 'corta') errores.clave = T.claveCorta;
  else if (ec === 'letraNumero') errores.clave = T.claveLetraNumero;
  else if (await clavesComprometidas.comprometida(b.clave as string)) errores.clave = T.claveComprometida;
  if (b.aceptaPolitica !== true) errores.aceptaPolitica = T.politicaObligatoria;
  return {
    errores,
    limpio: {
      tipo: b.tipoDocumento as 'CC' | 'CE' | 'PA',
      canonico: documentoCanonico(String(b.documento ?? '')),
      original: String(b.documento ?? '').trim(),
      nombres: n.ok ? n.valor : '',
      apellidos: a.ok ? a.valor : '',
      nacimiento: b.nacimiento as string,
      correo: normalizarCorreo(String(b.correo ?? '')),
      celular: celular as string,
      clave: b.clave as string,
    },
  };
}

@Controller()
export class RegistroController {
  @Post('registro')
  @HttpCode(200)
  async registrar(@Body() b: CuerpoRegistro, @Req() req: Request) {
    const ip = ipDe(req);
    const sede = await ipDeSede(ip);
    const limite = await par(pool, sede ? 'PAR-35registros' : 'PAR-30ip');
    if (await superaLimitePorMinuto(`registro:${ip}`, limite)) throw err.limite(T.demasiadosIntentos);

    const inicio = process.hrtime.bigint();
    const { errores, limpio } = await validarRegistro(b ?? {});
    const campos = Object.keys(errores);
    if (campos.length) throw err.dato(errores[campos[0]], 'VALIDACION', { errores });

    // Trabajo costoso siempre (S-99)
    const hashClave = await hash(limpio.clave, OPCIONES_ARGON);
    const ahora = reloj.now();
    const dia = fechaSede(ahora, config.zonaPorDefecto);

    // PAR-30 por correo al día: responde neutro con 200 y no envía (S-69, S-112)
    const limiteCorreo = await par(pool, 'PAR-30correo');
    const kc = `registro-correo:${limpio.correo}:${dia}`;
    const usosCorreo = await redis.incr(kc);
    if (usosCorreo === 1) await redis.expire(kc, 3 * 86400);
    if (usosCorreo > limiteCorreo) {
      await pool.query('INSERT INTO monitoreo (tipo, detalle, creado_en) VALUES ($1,$2,$3)', [
        'registro_limite_correo',
        JSON.stringify({ correoHash: sha256(limpio.correo), dia, intento: usosCorreo }),
        ahora,
      ]);
      await encolarCorreoNada();
      return respuestaNeutra(inicio);
    }

    try {
      await tx(async (c) => {
        const existeCorreo = await uno<{ id: string; correo: string; nombres: string }>(
          c,
          'SELECT id, correo, nombres FROM usuario WHERE correo = $1',
          [limpio.correo],
        );
        const existeDoc = await uno<{ id: string; correo: string; nombres: string }>(
          c,
          'SELECT id, correo, nombres FROM usuario WHERE tipo_doc = $1 AND documento_canonico = $2',
          [limpio.tipo, limpio.canonico],
        );
        if (existeCorreo || existeDoc) {
          await registroDuplicado(c, limpio.correo, (existeDoc ?? existeCorreo)!, !!existeCorreo, ahora);
          return;
        }
        const id = uuid7(ahora.getTime());
        await c.query(
          `INSERT INTO usuario (id, tipo_doc, documento_canonico, documento_original, nombres, apellidos, nacimiento, correo,
             celular_e164, estado_celular, hash_clave, rol, creado_en)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pendiente',$10,'paciente',$11)`,
          [id, limpio.tipo, limpio.canonico, limpio.original, limpio.nombres, limpio.apellidos, limpio.nacimiento, limpio.correo, limpio.celular, hashClave, ahora],
        );
        await c.query(
          `INSERT INTO consentimiento (id, usuario_id, tipo, version, otorgado_en, ip, canal) VALUES ($1,$2,'datos',$3,$4,$5,'web')`,
          [uuid7(), id, b.versionPolitica || config.versionPolitica, ahora, ip],
        );
        const token = await emitirToken(c, 'verificar_correo', id, ahora, VIGENCIA_ENLACE_MS);
        await encolarCorreo(c, {
          para: limpio.correo,
          asunto: T.asuntoContinuaRegistro,
          texto: `Hola ${limpio.nombres.split(' ')[0]}:\n\nPara continuar tu registro en MediReserva abre este enlace (vigente 24 horas):\n${enlaceWeb(`/verificar-correo?token=${token}`)}\n`,
        });
        await auditar({ usuarioId: id, rol: 'paciente', ip }, { accion: 'Registro de cuenta', entidad: 'usuario', entidadId: id, resultado: RESULTADO.exito }, c);
      });
    } catch (e) {
      // Carrera de dos registros con el mismo documento canónico (EC-V3-10): el perdedor recibe la respuesta neutra.
      if ((e as { code?: string }).code !== '23505') throw e;
    }
    return respuestaNeutra(inicio);
  }

  /** Verificación del correo con el enlace de 24 h. */
  @Post('verificar-correo')
  @HttpCode(200)
  async verificar(@Body() b: { token?: string }, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const ahora = reloj.now();
    const t = await uno<{ id: string; tipo: string; usuario_id: string | null; vence_en: Date; usado_en: Date | null; invalidado_en: Date | null }>(
      pool,
      `SELECT id, tipo, usuario_id, vence_en, usado_en, invalidado_en FROM token_un_uso
       WHERE token_hash = $1 AND tipo IN ('verificar_correo','registro_duplicado')`,
      [sha256(String(b?.token ?? ''))],
    );
    if (!t || t.usado_en || t.invalidado_en) throw err.dato(T.enlaceInvalido, 'ENLACE_INVALIDO');
    if (ahora.getTime() >= t.vence_en.getTime()) throw err.dato(T.enlaceVencido, 'ENLACE_VENCIDO', { accion: T.reenviarVerificacion });
    if (t.tipo === 'registro_duplicado') {
      await pool.query('UPDATE token_un_uso SET usado_en = $2 WHERE id = $1', [t.id, ahora]);
      return { resultado: 'duplicado', mensaje: T.registroNoCompletado };
    }
    const r = await tx(async (c) => {
      await c.query('UPDATE token_un_uso SET usado_en = $2 WHERE id = $1', [t.id, ahora]);
      await c.query('UPDATE usuario SET correo_verificado = true WHERE id = $1', [t.usuario_id]);
      await auditar({ usuarioId: t.usuario_id, rol: 'paciente', ip: ipDe(req) }, { accion: 'Verificación de correo', entidad: 'usuario', entidadId: t.usuario_id, resultado: RESULTADO.exito }, c);
      return crearSesion(c, t.usuario_id!, true, ipDe(req));
    });
    ponerCookie(res, r);
    return { resultado: 'verificado', siguiente: '/verificar-celular', mensaje: T.verificaCelular, token: r };
  }

  /** "Reenviar verificación" desde un enlace vencido. Respuesta neutra. */
  @Post('verificar-correo/reenviar')
  @HttpCode(200)
  async reenviarDesdeEnlace(@Body() b: { token?: string; correo?: string }) {
    const ahora = reloj.now();
    let usuarioId: string | undefined;
    if (b?.token) {
      const t = await uno<{ usuario_id: string; tipo: string }>(pool, 'SELECT usuario_id, tipo FROM token_un_uso WHERE token_hash = $1', [sha256(b.token)]);
      if (t?.tipo === 'verificar_correo') usuarioId = t.usuario_id;
    } else if (b?.correo) {
      const u = await uno<{ id: string }>(pool, 'SELECT id FROM usuario WHERE correo = $1', [normalizarCorreo(String(b.correo))]);
      usuarioId = u?.id;
    }
    if (usuarioId) {
      const u = await uno<{ id: string; correo: string; nombres: string; correo_verificado: boolean }>(
        pool,
        'SELECT id, correo, nombres, correo_verificado FROM usuario WHERE id = $1',
        [usuarioId],
      );
      if (u && !u.correo_verificado) {
        await tx(async (c) => {
          await c.query(`UPDATE token_un_uso SET invalidado_en = $2 WHERE usuario_id = $1 AND tipo = 'verificar_correo' AND usado_en IS NULL`, [u.id, ahora]);
          const token = await emitirToken(c, 'verificar_correo', u.id, ahora, VIGENCIA_ENLACE_MS);
          await encolarCorreo(c, {
            para: u.correo,
            asunto: T.asuntoContinuaRegistro,
            texto: `Hola ${u.nombres.split(' ')[0]}:\n\nEste es tu nuevo enlace para continuar tu registro (vigente 24 horas):\n${enlaceWeb(`/verificar-correo?token=${token}`)}\n`,
          });
        });
      }
    }
    return { mensaje: T.revisaCorreo };
  }
}

async function encolarCorreoNada() {
  await pool.query(`INSERT INTO trabajo (tipo, ejecutar_en, payload, estado) VALUES ('nada', $1, '{}', 'hecho')`, [reloj.now()]);
}

function respuestaNeutra(inicio: bigint) {
  const ms = Number(process.hrtime.bigint() - inicio) / 1e6;
  return { mensaje: T.revisaCorreo, tiempoServidorMs: Math.round(ms * 1000) / 1000 };
}

export async function emitirToken(c: { query: Function }, tipo: string, usuarioId: string | null, ahora: Date, vigenciaMs: number, datos: unknown = {}) {
  const token = tokenAleatorio();
  await (c as any).query(
    `INSERT INTO token_un_uso (id, token_hash, tipo, usuario_id, datos, creado_en, vence_en) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [uuid7(ahora.getTime()), sha256(token), tipo, usuarioId, JSON.stringify(datos), ahora, new Date(ahora.getTime() + vigenciaMs)],
  );
  return token;
}

async function registroDuplicado(
  c: any,
  correoDigitado: string,
  titular: { id: string; correo: string; nombres: string },
  mismoCorreo: boolean,
  ahora: Date,
) {
  if (!mismoCorreo) {
    // El correo digitado recibe "Continúa tu registro" con un enlace que lleva al mensaje de registro no completado (S-69).
    const token = await emitirToken(c, 'registro_duplicado', null, ahora, VIGENCIA_ENLACE_MS);
    await encolarCorreo(c, {
      para: correoDigitado,
      asunto: T.asuntoContinuaRegistro,
      texto: `Hola:\n\nPara continuar tu registro en MediReserva abre este enlace (vigente 24 horas):\n${enlaceWeb(`/verificar-correo?token=${token}`)}\n`,
    });
  }
  await encolarCorreo(c, {
    para: titular.correo,
    asunto: T.asuntoIntentoRegistro,
    texto:
      `Hola ${titular.nombres.split(' ')[0]}:\n\nAlguien intentó crear una cuenta en MediReserva con tus datos. Si fuiste tú, ya tienes una cuenta.\n` +
      `Iniciar sesión: ${enlaceWeb('/login')}\nRecuperar tu contraseña: ${enlaceWeb('/recuperar')}\n`,
  });
  await c.query('INSERT INTO monitoreo (tipo, detalle, creado_en) VALUES ($1,$2,$3)', ['registro_duplicado', JSON.stringify({ titular: titular.id }), ahora]);
}

export { q };
