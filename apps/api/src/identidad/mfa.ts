/**
 * MFA TOTP del personal interno (HU-1.5) y reinicio con doble aprobación (HU-1.3, S-48, S-84).
 */
import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { authenticator } from 'otplib';
import { RESULTADO, T } from '@medireserva/mensajes';
import { pool, q, tx, uno } from '../infra/db';
import { reloj } from '../infra/reloj';
import { err } from '../infra/errores';
import { encolarCorreo, enlaceWeb } from '../infra/notificador';
import { auditar } from '../infra/auditoria';
import { actor, denegar, exigirRol, INTERNOS, revocarSesiones, sesion } from '../infra/sesion';
import { esUuid, sha256, uuid7 } from '../infra/util';
import { emitirToken } from './registro';
import { totpValido } from './sesiones';

@Controller()
export class MfaController {
  @Post('mfa/configurar')
  @HttpCode(200)
  async configurar(@Req() req: Request) {
    const s = await sesion(req, { permitirSinMfa: true });
    if (!INTERNOS.includes(s.rol)) throw err.permiso();
    const u = await uno<{ mfa_activa: boolean }>(pool, 'SELECT mfa_activa FROM usuario WHERE id = $1', [s.usuarioId]);
    if (u?.mfa_activa) throw err.conflicto('La verificación en dos pasos ya está configurada', 'MFA_ACTIVA');
    const secreto = authenticator.generateSecret();
    await pool.query('UPDATE usuario SET mfa_secreto = $2 WHERE id = $1', [s.usuarioId, secreto]);
    return { secreto, otpauth: authenticator.keyuri(s.correo, 'MediReserva', secreto) };
  }

  @Post('mfa/activar')
  @HttpCode(200)
  async activar(@Body() b: { codigo?: string }, @Req() req: Request) {
    const s = await sesion(req, { permitirSinMfa: true });
    const u = await uno<{ mfa_secreto: string | null; mfa_activa: boolean }>(pool, 'SELECT mfa_secreto, mfa_activa FROM usuario WHERE id = $1', [s.usuarioId]);
    if (!u?.mfa_secreto || u.mfa_activa) throw err.conflicto('Primero genera el código de configuración', 'MFA_SIN_SECRETO');
    if (!totpValido(u.mfa_secreto, b?.codigo)) throw err.dato(T.mfaInvalida, 'MFA_INVALIDA');
    await tx(async (c) => {
      await c.query('UPDATE usuario SET mfa_activa = true WHERE id = $1', [s.usuarioId]);
      await c.query('UPDATE sesion SET mfa_ok = true WHERE id = $1', [s.sesionId]);
      await auditar(actor(s), { accion: 'Configuración de MFA', entidad: 'usuario', entidadId: s.usuarioId, resultado: RESULTADO.exito }, c);
    });
    return { mensaje: 'Verificación en dos pasos activada', siguiente: s.rol === 'medico' || s.rol === 'recepcionista' ? '/agenda' : '/admin' };
  }

  /** Enlace de configuración tras un reinicio aprobado (vigente 24 h). */
  @Get('mfa/enlace/:token')
  async enlace(@Param('token') token: string) {
    const t = await uno<{ vence_en: Date; usado_en: Date | null; invalidado_en: Date | null }>(
      pool,
      `SELECT vence_en, usado_en, invalidado_en FROM token_un_uso WHERE token_hash = $1 AND tipo = 'configurar_mfa'`,
      [sha256(token)],
    );
    if (!t || t.usado_en || t.invalidado_en || reloj.now().getTime() >= t.vence_en.getTime()) throw err.dato(T.enlaceInvalido, 'ENLACE_INVALIDO');
    return { valido: true, siguiente: '/login' };
  }

  /** Solicitud de reinicio de MFA: exige la verificación de identidad registrada (S-84). */
  /** Solicitudes pendientes de aprobación (las ve cualquier Administrador general). */
  @Get('admin/mfa-reinicios')
  async pendientes(@Req() req: Request) {
    await exigirRol(req, ['admin_general'], 'Consulta de reinicios de MFA');
    return q(
      pool,
      `SELECT a.id, o.correo AS objetivo, so.correo AS solicitante, a.motivo, a.documento_verificado AS documento
       FROM aprobacion_mfa a JOIN usuario o ON o.id = a.objetivo_id JOIN usuario so ON so.id = a.solicitante_id
       WHERE a.aprobada_en IS NULL ORDER BY a.creada_en`,
    );
  }

  @Post('admin/mfa-reinicios')
  @HttpCode(201)
  async solicitar(@Body() b: { usuarioId?: string; documento?: string; verificadoPor?: string; motivo?: string }, @Req() req: Request) {
    const s = await exigirRol(req, ['admin_general'], 'Solicitud de reinicio de MFA', 'usuario', b?.usuarioId);
    if (!b?.documento?.trim() || !b?.verificadoPor?.trim() || !b?.motivo?.trim()) {
      await auditar(actor(s), { accion: 'Solicitud de reinicio de MFA', entidad: 'usuario', entidadId: b?.usuarioId ?? null, resultado: RESULTADO.rechazado, detalle: { motivo: 'sin verificación de identidad' } });
      throw err.dato(T.reinicioSinVerificacion, 'SIN_VERIFICACION');
    }
    if (!esUuid(b.usuarioId)) throw err.dato('Selecciona el usuario', 'USUARIO');
    const obj = await uno<{ id: string; rol: string }>(pool, 'SELECT id, rol FROM usuario WHERE id = $1', [b.usuarioId]);
    if (!obj || !INTERNOS.includes(obj.rol as never)) throw err.dato('Selecciona un usuario interno', 'USUARIO');
    const id = uuid7();
    await tx(async (c) => {
      await c.query(
        `INSERT INTO aprobacion_mfa (id, objetivo_id, solicitante_id, documento_verificado, verificado_por, motivo, creada_en) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [id, obj.id, s.usuarioId, b.documento!.trim(), b.verificadoPor!.trim(), b.motivo!.trim(), reloj.now()],
      );
      await auditar(actor(s), { accion: 'Solicitud de reinicio de MFA', entidad: 'usuario', entidadId: obj.id, resultado: RESULTADO.exito, detalle: { documento: b.documento, verificadoPor: b.verificadoPor, motivo: b.motivo } }, c);
    });
    return { id, estado: 'pendiente de aprobación' };
  }

  @Post('admin/mfa-reinicios/:id/aprobar')
  @HttpCode(200)
  async aprobar(@Param('id') id: string, @Req() req: Request) {
    const s = await exigirRol(req, ['admin_general'], 'Aprobación de reinicio de MFA', 'aprobacion_mfa', id);
    if (!esUuid(id)) await denegar(s, 'Aprobación de reinicio de MFA', 'aprobacion_mfa', id);
    const a = await uno<{ id: string; objetivo_id: string; solicitante_id: string; aprobada_en: Date | null; documento_verificado: string; motivo: string }>(
      pool,
      'SELECT id, objetivo_id, solicitante_id, aprobada_en, documento_verificado, motivo FROM aprobacion_mfa WHERE id = $1',
      [id],
    );
    if (!a) return denegar(s, 'Aprobación de reinicio de MFA', 'aprobacion_mfa', id);
    if (a.solicitante_id === s.usuarioId) {
      await auditar(actor(s), { accion: 'Aprobación de reinicio de MFA', entidad: 'usuario', entidadId: a.objetivo_id, resultado: RESULTADO.rechazado, detalle: { motivo: 'el solicitante no puede aprobar' } });
      throw err.conflicto(T.reinicioPropio, 'APROBADOR_IGUAL');
    }
    if (a.aprobada_en) throw err.conflicto('La solicitud ya fue aprobada', 'YA_APROBADA');
    const ahora = reloj.now();
    await tx(async (c) => {
      await c.query('UPDATE aprobacion_mfa SET aprobador_id = $2, aprobada_en = $3 WHERE id = $1', [a.id, s.usuarioId, ahora]);
      await c.query('UPDATE usuario SET mfa_activa = false, mfa_secreto = NULL WHERE id = $1', [a.objetivo_id]);
      await revocarSesiones(c, a.objetivo_id);
      const u = await uno<{ correo: string; nombres: string }>(c, 'SELECT correo, nombres FROM usuario WHERE id = $1', [a.objetivo_id]);
      const token = await emitirToken(c, 'configurar_mfa', a.objetivo_id, ahora, 24 * 3600_000);
      await encolarCorreo(c, {
        para: u!.correo,
        asunto: T.asuntoConfigurarMfa,
        texto: `Hola ${u!.nombres.split(' ')[0]}:\n\nTu verificación en dos pasos se reinició. Configúrala de nuevo desde este enlace (vigente 24 horas):\n${enlaceWeb(`/mfa/enlace?token=${token}`)}\n`,
      });
      await auditar(actor(s), {
        accion: 'Reinicio de MFA',
        entidad: 'usuario',
        entidadId: a.objetivo_id,
        resultado: RESULTADO.exito,
        detalle: { solicitante: a.solicitante_id, aprobador: s.usuarioId, motivo: a.motivo, documento: a.documento_verificado },
      }, c);
    });
    return { mensaje: 'Reinicio de MFA aplicado' };
  }
}
