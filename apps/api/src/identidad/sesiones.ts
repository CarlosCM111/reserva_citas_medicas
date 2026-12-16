/**
 * HU-1.2 Iniciar y cerrar sesión (RF-008, RNF-008, PAR-22, PAR-23, S-47, S-102).
 * El contador de fallos se lleva por el correo digitado normalizado, exista o no la cuenta.
 * La cuenta nunca se bloquea; desde el 4.º intento se exige CAPTCHA (400, MSG-03).
 */
import { fechaTexto, suspensionVigente } from '../reservas/inasistencias';
import { Body, Controller, Delete, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { hash, verify } from '@node-rs/argon2';
import { authenticator } from 'otplib';
import { normalizarCorreo } from '@medireserva/dominio';
import { formatoCelular, msg, RESULTADO, T } from '@medireserva/mensajes';
import { pool, tx, uno } from '../infra/db';
import { reloj } from '../infra/reloj';
import { err, NegocioError } from '../infra/errores';
import { parametrosVigentes } from '../infra/parametros';
import { superaLimitePorMinuto } from '../infra/redis';
import { captcha } from '../infra/puertos';
import { encolarCorreo, enlaceWeb } from '../infra/notificador';
import { auditar } from '../infra/auditoria';
import { crearSesion, INTERNOS, ipDe, ponerCookie, quitarCookie, Rol, sesion } from '../infra/sesion';
import { sha256 } from '../infra/util';
import { emitirToken, OPCIONES_ARGON } from './registro';
import { ipDeSede } from '../catalogo/ips';

let hashFicticio: string | null = null;
async function hashParaComparar(): Promise<string> {
  if (!hashFicticio) hashFicticio = await hash('clave-ficticia-para-igualar-tiempos-2026', OPCIONES_ARGON);
  return hashFicticio;
}

const LIMITE_LOGIN_IP = 60;

/** Verificación TOTP contra el reloj del sistema (simulado en QA). */
export function totpValido(secreto: string, codigo: unknown): boolean {
  if (typeof codigo !== 'string' || !/^\d{6}$/.test(codigo)) return false;
  authenticator.options = { window: 1, epoch: reloj.now().getTime() } as any;
  try {
    return authenticator.check(codigo, secreto);
  } finally {
    authenticator.resetOptions();
  }
}

interface Usuario {
  id: string;
  hash_clave: string | null;
  rol: Rol;
  activo: boolean;
  anonimizado: boolean;
  correo_verificado: boolean;
  estado_celular: string;
  celular_e164: string | null;
  mfa_activa: boolean;
  mfa_secreto: string | null;
  nombres: string;
  correo: string;
}

@Controller()
export class SesionesController {
  @Post('sesion')
  @HttpCode(200)
  async iniciar(
    @Body() b: { correo?: string; clave?: string; captcha?: string },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const ip = ipDe(req);
    const sedeIp = await ipDeSede(ip);
    if (await superaLimitePorMinuto(`login:${ip}`, sedeIp ? 600 : LIMITE_LOGIN_IP)) throw err.limite(T.demasiadosIntentos);
    const inicio = process.hrtime.bigint();
    const correo = normalizarCorreo(String(b?.correo ?? ''));
    const clave = String(b?.clave ?? '');
    const { valores: p } = await parametrosVigentes(pool);
    const ahora = reloj.now();

    // Contador por correo digitado (S-102); se reinicia tras PAR-22 (b) sin fallos
    const cont = await uno<{ fallos: number; ultimo_fallo: Date | null; alerta_enviada_en: Date | null }>(
      pool,
      'SELECT fallos, ultimo_fallo, alerta_enviada_en FROM contador_fallos WHERE correo = $1',
      [correo],
    );
    let fallos = cont?.fallos ?? 0;
    if (cont?.ultimo_fallo && ahora.getTime() - cont.ultimo_fallo.getTime() >= (p['PAR-22b'] as number) * 60_000) fallos = 0;

    const usuario = await uno<Usuario>(
      pool,
      `SELECT id, hash_clave, rol, activo, anonimizado, correo_verificado, estado_celular, celular_e164, mfa_activa, mfa_secreto, nombres, correo
       FROM usuario WHERE correo = $1`,
      [correo],
    );

    if (fallos >= (p['PAR-22a'] as number) && !(await captcha.valido(b?.captcha))) {
      await verify(await hashParaComparar(), clave).catch(() => false); // mismo costo (S-99)
      res.setHeader('server-timing', `app;dur=${ms(inicio)}`);
      throw err.dato(msg('MSG-03'), 'CAPTCHA_REQUERIDO');
    }

    const okClave = await verify(usuario?.hash_clave ?? (await hashParaComparar()), clave).catch(() => false);
    const valido = !!usuario && !!usuario.hash_clave && okClave && usuario.activo && !usuario.anonimizado;

    if (!valido) {
      fallos += 1;
      let alerta = cont?.alerta_enviada_en ?? null;
      if (usuario && fallos === (p['PAR-22c'] as number) && (!alerta || ahora.getTime() - alerta.getTime() >= 24 * 3600_000)) {
        alerta = ahora;
        await encolarCorreo(pool, {
          para: usuario.correo,
          asunto: T.asuntoAlertaFallos,
          texto: `Hola ${usuario.nombres.split(' ')[0]}:\n\nDetectamos ${fallos} intentos fallidos seguidos de inicio de sesión en tu cuenta. Tu cuenta no se bloqueó. Si no fuiste tú, cambia tu contraseña: ${enlaceWeb('/recuperar')}\n`,
        });
      }
      await pool.query(
        `INSERT INTO contador_fallos (correo, fallos, ultimo_fallo, alerta_enviada_en) VALUES ($1,$2,$3,$4)
         ON CONFLICT (correo) DO UPDATE SET fallos = $2, ultimo_fallo = $3, alerta_enviada_en = $4`,
        [correo, fallos, ahora, alerta],
      );
      if (usuario) {
        await auditar({ usuarioId: usuario.id, rol: usuario.rol, ip }, { accion: 'Inicio de sesión', entidad: 'usuario', entidadId: usuario.id, resultado: RESULTADO.rechazado });
      }
      res.setHeader('server-timing', `app;dur=${ms(inicio)}`);
      throw err.sesion(T.credencialesIncorrectas, 'CREDENCIALES');
    }

    // Éxito: el contador vuelve a 0
    await pool.query('DELETE FROM contador_fallos WHERE correo = $1', [correo]);
    const u = usuario!;
    if (!u.correo_verificado) {
      throw new NegocioError(403, T.verificaCorreo, 'CORREO_NO_VERIFICADO', { accion: msg('MSG-04') });
    }

    if (INTERNOS.includes(u.rol)) {
      if (!u.mfa_activa) {
        // Sesión restringida: solo puede configurar la MFA (TC-1.5-01)
        const token = await crearSesion(pool, u.id, false, ip);
        ponerCookie(res, token);
        return { paso: 'configurar_mfa', mensaje: T.mfaConfigurar, siguiente: '/mfa/configurar', token };
      }
      const desafio = await emitirToken(pool, 'desafio_mfa', u.id, ahora, 5 * 60_000);
      return { paso: 'totp', mensaje: T.mfaRequerida, desafio };
    }

    const token = await tx(async (c) => {
      await auditar({ usuarioId: u.id, rol: u.rol, ip }, { accion: 'Inicio de sesión', entidad: 'usuario', entidadId: u.id, resultado: RESULTADO.exito }, c);
      return crearSesion(c, u.id, true, ip);
    });
    ponerCookie(res, token);
    const pedirCelular = u.estado_celular !== 'verificado';
    return {
      paso: 'listo',
      siguiente: pedirCelular ? '/verificar-celular' : '/mis-citas',
      pedirVerificarCelular: pedirCelular,
      celular: u.celular_e164 ? formatoCelular(u.celular_e164) : null,
      token,
      tiempoServidorMs: ms(inicio),
    };
  }

  /** Segundo paso del personal interno: código TOTP (HU-1.5, S-48). */
  @Post('sesion/totp')
  @HttpCode(200)
  async totp(@Body() b: { desafio?: string; codigo?: string }, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const ahora = reloj.now();
    const t = await uno<{ id: string; usuario_id: string; vence_en: Date; usado_en: Date | null }>(
      pool,
      `SELECT id, usuario_id, vence_en, usado_en FROM token_un_uso WHERE token_hash = $1 AND tipo = 'desafio_mfa'`,
      [sha256(String(b?.desafio ?? ''))],
    );
    if (!t || t.usado_en || ahora >= t.vence_en) throw err.sesion(T.sesionRequerida, 'DESAFIO_VENCIDO');
    const u = await uno<{ id: string; rol: Rol; mfa_secreto: string; activo: boolean }>(
      pool,
      'SELECT id, rol, mfa_secreto, activo FROM usuario WHERE id = $1',
      [t.usuario_id],
    );
    if (!u?.activo || !u.mfa_secreto) throw err.sesion(T.credencialesIncorrectas, 'CREDENCIALES');
    if (!totpValido(u.mfa_secreto, b?.codigo)) {
      await auditar({ usuarioId: u.id, rol: u.rol, ip: ipDe(req) }, { accion: 'Verificación MFA', entidad: 'usuario', entidadId: u.id, resultado: RESULTADO.rechazado });
      throw err.sesion(T.mfaInvalida, 'MFA_INVALIDA');
    }
    const token = await tx(async (c) => {
      await c.query('UPDATE token_un_uso SET usado_en = $2 WHERE id = $1', [t.id, ahora]);
      await auditar({ usuarioId: u.id, rol: u.rol, ip: ipDe(req) }, { accion: 'Inicio de sesión', entidad: 'usuario', entidadId: u.id, resultado: RESULTADO.exito }, c);
      return crearSesion(c, u.id, true, ipDe(req));
    });
    ponerCookie(res, token);
    return { paso: 'listo', siguiente: u.rol === 'medico' || u.rol === 'recepcionista' ? '/agenda' : '/admin', token };
  }

  @Delete('sesion')
  @HttpCode(200)
  async cerrar(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    try {
      const s = await sesion(req, { permitirSinMfa: true });
      await pool.query('UPDATE sesion SET revocada_en = $2 WHERE id = $1', [s.sesionId, reloj.now()]);
      await auditar({ usuarioId: s.usuarioId, rol: s.rol, ip: s.ip }, { accion: 'Cierre de sesión', entidad: 'usuario', entidadId: s.usuarioId, resultado: RESULTADO.exito });
    } catch {
      /* cerrar sin sesión no es error */
    }
    quitarCookie(res);
    return { mensaje: 'Sesión cerrada' };
  }

  /** Datos de la sesión actual para la interfaz. */
  @Get('yo')
  async yo(@Req() req: Request) {
    const s = await sesion(req, { permitirSinMfa: true });
    const u = await uno<{ nombres: string; apellidos: string; correo: string; celular_e164: string | null; estado_celular: string; correo_verificado: boolean; whatsapp_activo: boolean; mfa_activa: boolean }>(
      pool,
      'SELECT nombres, apellidos, correo, celular_e164, estado_celular, correo_verificado, whatsapp_activo, mfa_activa FROM usuario WHERE id = $1',
      [s.usuarioId],
    );
    // HU-7.2: "Suspendida hasta el ..." en el perfil del paciente
    const suspendida = s.rol === 'paciente' ? await suspensionVigente(pool, s.usuarioId, reloj.now()) : null;
    return {
      id: s.usuarioId,
      suspendidaHasta: suspendida ? fechaTexto(suspendida) : null,
      rol: s.rol,
      mfaOk: s.mfaOk,
      sedes: s.sedes,
      medicoId: s.medicoId,
      nombres: u!.nombres,
      apellidos: u!.apellidos,
      correo: u!.correo,
      celular: u!.celular_e164 ? formatoCelular(u!.celular_e164) : null,
      estadoCelular: u!.estado_celular,
      estadoCuenta: suspendida
        ? T.suspendidaHasta(fechaTexto(suspendida))
        : !u!.correo_verificado ? T.pendienteVerificacion : u!.estado_celular === 'pendiente' ? T.pendienteVerificacion : 'Activa',
      whatsapp: u!.whatsapp_activo,
      mfaActiva: u!.mfa_activa,
    };
  }
}

function ms(inicio: bigint) {
  return Math.round((Number(process.hrtime.bigint() - inicio) / 1e6) * 1000) / 1000;
}
