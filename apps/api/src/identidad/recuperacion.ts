/**
 * HU-1.3 Recuperar contraseña (RF-008, PAR-24 congelado en el enlace, S-48).
 * Respuesta neutra para correos existentes e inexistentes; un enlace nuevo invalida el anterior;
 * al cambiar la contraseña se cierran todas las sesiones; la MFA del personal no se reinicia.
 */
import { Body, Controller, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { hash } from '@node-rs/argon2';
import { normalizarCorreo, validarClave } from '@medireserva/dominio';
import { RESULTADO, T } from '@medireserva/mensajes';
import { pool, tx, uno } from '../infra/db';
import { reloj } from '../infra/reloj';
import { err } from '../infra/errores';
import { par } from '../infra/parametros';
import { superaLimitePorMinuto } from '../infra/redis';
import { clavesComprometidas } from '../infra/puertos';
import { encolar } from '../infra/trabajos';
import { encolarCorreo, enlaceWeb } from '../infra/notificador';
import { auditar } from '../infra/auditoria';
import { ipDe, revocarSesiones } from '../infra/sesion';
import { sha256 } from '../infra/util';
import { emitirToken, OPCIONES_ARGON } from './registro';

async function tokenVigente(token: string) {
  const t = await uno<{ id: string; usuario_id: string; vence_en: Date; usado_en: Date | null; invalidado_en: Date | null }>(
    pool,
    `SELECT id, usuario_id, vence_en, usado_en, invalidado_en FROM token_un_uso WHERE token_hash = $1 AND tipo = 'recuperacion'`,
    [sha256(token)],
  );
  if (!t || t.usado_en || t.invalidado_en || reloj.now().getTime() >= t.vence_en.getTime()) throw err.dato(T.enlaceInvalido, 'ENLACE_INVALIDO');
  return t;
}

@Controller('recuperacion')
export class RecuperacionController {
  @Post()
  @HttpCode(200)
  async solicitar(@Body() b: { correo?: string }, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const inicio = process.hrtime.bigint();
    const ip = ipDe(req);
    if (await superaLimitePorMinuto(`recuperacion:${ip}`, 30)) throw err.limite(T.demasiadosIntentos);
    const correo = normalizarCorreo(String(b?.correo ?? ''));
    const ahora = reloj.now();
    const u = await uno<{ id: string; nombres: string; correo: string; activo: boolean; anonimizado: boolean }>(
      pool,
      'SELECT id, nombres, correo, activo, anonimizado FROM usuario WHERE correo = $1',
      [correo],
    );
    await tx(async (c) => {
      if (u && u.activo && !u.anonimizado) {
        await c.query(`UPDATE token_un_uso SET invalidado_en = $2 WHERE usuario_id = $1 AND tipo = 'recuperacion' AND usado_en IS NULL AND invalidado_en IS NULL`, [u.id, ahora]);
        const minutos = await par(c, 'PAR-24');
        const token = await emitirToken(c, 'recuperacion', u.id, ahora, minutos * 60_000);
        await encolarCorreo(c, {
          para: u.correo,
          asunto: T.asuntoRecuperacion,
          texto: `Hola ${u.nombres.split(' ')[0]}:\n\nPara definir una nueva contraseña abre este enlace (vigente ${minutos} minutos, un solo uso):\n${enlaceWeb(`/restablecer?token=${token}`)}\n`,
        });
      } else {
        // Mismo trabajo transaccional para igualar tiempos (S-99)
        await par(c, 'PAR-24');
        await encolar(c, 'nada', {});
      }
    });
    res.setHeader('server-timing', `app;dur=${Number(process.hrtime.bigint() - inicio) / 1e6}`);
    return { mensaje: T.recuperacionNeutra };
  }

  @Get(':token')
  async validar(@Param('token') token: string) {
    await tokenVigente(token);
    return { valido: true };
  }

  @Post(':token')
  @HttpCode(200)
  async restablecer(@Param('token') token: string, @Body() b: { clave?: string }, @Req() req: Request) {
    const t = await tokenVigente(token);
    const e = validarClave(b?.clave);
    if (e === 'corta') throw err.dato(T.claveCorta, 'CLAVE');
    if (e === 'letraNumero') throw err.dato(T.claveLetraNumero, 'CLAVE');
    if (await clavesComprometidas.comprometida(String(b.clave))) throw err.dato(T.claveComprometida, 'CLAVE');
    const h = await hash(String(b.clave), OPCIONES_ARGON);
    const ahora = reloj.now();
    await tx(async (c) => {
      const usado = await c.query(`UPDATE token_un_uso SET usado_en = $2 WHERE id = $1 AND usado_en IS NULL`, [t.id, ahora]);
      if (usado.rowCount !== 1) throw err.dato(T.enlaceInvalido, 'ENLACE_INVALIDO');
      await c.query('UPDATE usuario SET hash_clave = $2 WHERE id = $1', [t.usuario_id, h]);
      await revocarSesiones(c, t.usuario_id);
      const u = await uno<{ rol: string }>(c, 'SELECT rol FROM usuario WHERE id = $1', [t.usuario_id]);
      await auditar({ usuarioId: t.usuario_id, rol: u?.rol, ip: ipDe(req) }, { accion: 'Restablecimiento de contraseña', entidad: 'usuario', entidadId: t.usuario_id, resultado: RESULTADO.exito }, c);
    });
    return { mensaje: T.claveActualizada, siguiente: '/login' };
  }
}
