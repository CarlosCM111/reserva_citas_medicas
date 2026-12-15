/**
 * HU-1.5 Gestionar usuarios internos, roles y MFA (RF-009, RF-016, S-62, S-84, S-91, S-113).
 */
import { Body, Controller, Get, HttpCode, Param, Post, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import { hash } from '@node-rs/argon2';
import { correoValido, normalizarCorreo, validarClave, validarNombre } from '@medireserva/dominio';
import { msg, RESULTADO, T } from '@medireserva/mensajes';
import { pool, q, tx, uno } from '../infra/db';
import { reloj } from '../infra/reloj';
import { err } from '../infra/errores';
import { encolarCorreo, enlaceWeb } from '../infra/notificador';
import { auditar } from '../infra/auditoria';
import { actor, denegar, exigirRol, INTERNOS, Rol, revocarSesiones, SesionActiva } from '../infra/sesion';
import { esUuid, sha256, uuid7 } from '../infra/util';
import { clavesComprometidas } from '../infra/puertos';
import { emitirToken, OPCIONES_ARGON } from './registro';
import { citasFuturas, reservasEnCurso } from '../agenda/dependencias';
import { config } from '../config';

const ROLES_ADMIN: Rol[] = ['admin_sede', 'admin_general'];
const ROLES_INTERNOS = INTERNOS;

async function nombresSedes(ids: string[]): Promise<Map<string, string>> {
  const r = await q<{ id: string; nombre: string }>(pool, 'SELECT id, nombre FROM sede WHERE id = ANY($1)', [ids]);
  return new Map(r.map((x) => [x.id, x.nombre]));
}

async function adminsGeneralesActivos(c: any, excepto?: string): Promise<number> {
  const r = await uno<{ n: number }>(c, `SELECT count(*)::int AS n FROM usuario WHERE rol = 'admin_general' AND activo AND id <> COALESCE($1, '00000000-0000-0000-0000-000000000000'::uuid)`, [excepto ?? null]);
  return r?.n ?? 0;
}

/** Un Administrador de sede solo opera sobre sus sedes y no crea administradores. */
async function validarAlcance(s: SesionActiva, rolDestino: Rol | undefined, sedes: string[], accion: string, entidadId?: string) {
  if (s.rol === 'admin_general') return;
  if (rolDestino && ROLES_ADMIN.includes(rolDestino)) {
    await auditar(actor(s), { accion, entidad: 'usuario', entidadId: entidadId ?? null, resultado: RESULTADO.denegado, detalle: { rol: rolDestino } });
    throw err.permiso(msg('MSG-06'));
  }
  const ajenas = sedes.filter((x) => !s.sedes.includes(x));
  if (ajenas.length) {
    const nombres = await nombresSedes(ajenas);
    await auditar(actor(s), { accion, entidad: 'usuario', entidadId: entidadId ?? null, resultado: RESULTADO.denegado, detalle: { sedes: [...nombres.values()] } });
    throw err.permiso(T.sinPermisosSede(nombres.get(ajenas[0]) ?? 'esa sede'));
  }
}

@Controller()
export class UsuariosController {
  @Get('admin/usuarios')
  async listar(@Req() req: Request) {
    const s = await exigirRol(req, ['admin_sede', 'admin_general'], 'Consulta de usuarios internos');
    const filas = await q(
      pool,
      `SELECT u.id, u.correo, u.nombres, u.apellidos, u.rol, u.activo, u.mfa_activa,
              COALESCE(array_agg(a.sede_id) FILTER (WHERE a.sede_id IS NOT NULL), '{}') AS sedes
       FROM usuario u LEFT JOIN asignacion_sede a ON a.usuario_id = u.id
       WHERE u.rol <> 'paciente' GROUP BY u.id ORDER BY u.nombres`,
    );
    return s.rol === 'admin_general' ? filas : filas.filter((f: any) => f.sedes.some((x: string) => s.sedes.includes(x)) && !ROLES_ADMIN.includes(f.rol));
  }

  /** Alta de usuario interno con invitación; la MFA se exige antes del primer acceso. */
  @Post('admin/usuarios')
  @HttpCode(201)
  async crear(
    @Body() b: { correo?: string; nombres?: string; apellidos?: string; rol?: Rol; sedes?: string[]; especialidades?: string[] },
    @Req() req: Request,
  ) {
    const s = await exigirRol(req, ['admin_sede', 'admin_general'], 'Alta de usuario interno');
    const rol = b?.rol as Rol;
    const sedes = Array.isArray(b?.sedes) ? b.sedes.filter(esUuid) : [];
    await validarAlcance(s, rol, sedes, 'Alta de usuario interno');
    if (!ROLES_INTERNOS.includes(rol)) throw err.dato('Selecciona un rol válido', 'ROL');
    if (!correoValido(b?.correo)) throw err.dato(T.correoInvalido, 'CORREO');
    const n = validarNombre(b?.nombres);
    const a = validarNombre(b?.apellidos);
    if (!n.ok || !a.ok) throw err.dato(T.nombreCaracteres, 'NOMBRE');
    if (rol !== 'admin_general' && !sedes.length) throw err.dato('Asigna al menos una sede', 'SEDES');
    const correo = normalizarCorreo(b!.correo!);
    const ahora = reloj.now();
    const id = uuid7(ahora.getTime());
    await tx(async (c) => {
      await c.query(
        `INSERT INTO usuario (id, nombres, apellidos, correo, correo_verificado, estado_celular, rol, creado_en)
         VALUES ($1,$2,$3,$4,true,'verificado',$5,$6)`,
        [id, n.valor, a.valor, correo, rol, ahora],
      );
      for (const sede of sedes) await c.query('INSERT INTO asignacion_sede (usuario_id, sede_id) VALUES ($1,$2)', [id, sede]);
      if (rol === 'medico') {
        const medicoId = uuid7();
        await c.query('INSERT INTO medico (id, usuario_id, nombre) VALUES ($1,$2,$3)', [medicoId, id, `${n.valor} ${a.valor}`]);
        for (const esp of (b.especialidades ?? []).filter(esUuid))
          for (const sede of sedes)
            await c.query('INSERT INTO medico_especialidad_sede (medico_id, especialidad_id, sede_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [medicoId, esp, sede]);
      }
      const token = await emitirToken(c, 'invitacion', id, ahora, 72 * 3600_000);
      await encolarCorreo(c, {
        para: correo,
        asunto: T.asuntoInvitacion,
        texto: `Hola ${n.valor.split(' ')[0]}:\n\nTe crearon una cuenta en MediReserva. Define tu contraseña desde este enlace (vigente 72 horas) y luego configura la verificación en dos pasos:\n${enlaceWeb(`/invitacion?token=${token}`)}\n`,
      });
      await auditar(actor(s), { accion: 'Alta de usuario interno', entidad: 'usuario', entidadId: id, despues: { correo, rol, sedes }, resultado: RESULTADO.exito }, c);
    });
    return { id, mensaje: 'Invitación enviada' };
  }

  @Put('admin/usuarios/:id')
  async editar(@Param('id') id: string, @Body() b: { rol?: Rol; sedes?: string[]; activo?: boolean }, @Req() req: Request) {
    const s = await exigirRol(req, ['admin_sede', 'admin_general'], 'Edición de usuario interno', 'usuario', id);
    if (!esUuid(id)) await denegar(s, 'Edición de usuario interno', 'usuario', id);
    const u = await uno<{ id: string; rol: Rol; activo: boolean; correo: string }>(pool, `SELECT id, rol, activo, correo FROM usuario WHERE id = $1 AND rol <> 'paciente'`, [id]);
    const sedesActuales = u ? (await q<{ sede_id: string }>(pool, 'SELECT sede_id FROM asignacion_sede WHERE usuario_id = $1', [id])).map((r) => r.sede_id) : [];
    if (!u || (s.rol === 'admin_sede' && (ROLES_ADMIN.includes(u.rol) || !sedesActuales.some((x) => s.sedes.includes(x))))) {
      await denegar(s, 'Edición de usuario interno', 'usuario', id);
    }
    const sedesNuevas = Array.isArray(b?.sedes) ? b.sedes.filter(esUuid) : undefined;
    await validarAlcance(s, b?.rol, sedesNuevas ?? [], 'Edición de usuario interno', id);
    const ahora = reloj.now();

    // Mínimo 2 Administradores generales activos (S-84)
    const degrada = u!.rol === 'admin_general' && b?.rol && b.rol !== 'admin_general';
    const desactiva = b?.activo === false && u!.activo;
    if ((degrada || (desactiva && u!.rol === 'admin_general')) && (await adminsGeneralesActivos(pool, id)) < 2) {
      await auditar(actor(s), { accion: 'Edición de usuario interno', entidad: 'usuario', entidadId: id, resultado: RESULTADO.rechazado, detalle: { regla: 'mínimo 2 administradores generales' } });
      throw err.conflicto(T.minimoAdmins, 'MINIMO_ADMINS');
    }
    // Médico: citas futuras y reservas en curso (S-62, S-91, S-113)
    if (desactiva && u!.rol === 'medico') {
      const m = await uno<{ id: string }>(pool, 'SELECT id FROM medico WHERE usuario_id = $1', [id]);
      if (m) {
        const citas = await citasFuturas(pool, { medicoId: m.id }, ahora);
        if (citas > 0) {
          await auditar(actor(s), { accion: 'Desactivación de médico', entidad: 'usuario', entidadId: id, resultado: RESULTADO.rechazado, detalle: { citasFuturas: citas } });
          throw err.conflicto(T.medicoConCitas(citas), 'CITAS_FUTURAS');
        }
        const enCurso = await reservasEnCurso(pool, { medicoId: m.id }, ahora, config.zonaPorDefecto);
        if (enCurso.n > 0) {
          await auditar(actor(s), { accion: 'Desactivación de médico', entidad: 'usuario', entidadId: id, resultado: RESULTADO.rechazado, detalle: enCurso });
          throw err.conflicto(T.reservasEnCurso(enCurso.n, enCurso.hora!), 'RESERVAS_EN_CURSO');
        }
      }
    }
    await tx(async (c) => {
      if (b?.rol) await c.query('UPDATE usuario SET rol = $2 WHERE id = $1', [id, b.rol]);
      if (sedesNuevas) {
        await c.query('DELETE FROM asignacion_sede WHERE usuario_id = $1', [id]);
        for (const x of sedesNuevas) await c.query('INSERT INTO asignacion_sede (usuario_id, sede_id) VALUES ($1,$2)', [id, x]);
      }
      if (typeof b?.activo === 'boolean') {
        await c.query('UPDATE usuario SET activo = $2 WHERE id = $1', [id, b.activo]);
        await c.query('UPDATE medico SET activo = $2 WHERE usuario_id = $1', [id, b.activo]);
        if (!b.activo) await revocarSesiones(c, id); // cierre inmediato de sesiones
      }
      await auditar(actor(s), { accion: 'Edición de usuario interno', entidad: 'usuario', entidadId: id, antes: { rol: u!.rol, activo: u!.activo, sedes: sedesActuales }, despues: b, resultado: RESULTADO.exito }, c);
    });
    return { mensaje: 'Usuario actualizado' };
  }

  /** La persona invitada define su contraseña. */
  @Get('invitacion/:token')
  async verInvitacion(@Param('token') token: string) {
    const t = await uno<{ vence_en: Date; usado_en: Date | null }>(pool, `SELECT vence_en, usado_en FROM token_un_uso WHERE token_hash = $1 AND tipo = 'invitacion'`, [sha256(token)]);
    if (!t || t.usado_en || reloj.now() >= t.vence_en) throw err.dato(T.enlaceInvalido, 'ENLACE_INVALIDO');
    return { valido: true };
  }

  @Post('invitacion/:token')
  @HttpCode(200)
  async aceptarInvitacion(@Param('token') token: string, @Body() b: { clave?: string }, @Req() req: Request) {
    const t = await uno<{ id: string; usuario_id: string; vence_en: Date; usado_en: Date | null }>(
      pool,
      `SELECT id, usuario_id, vence_en, usado_en FROM token_un_uso WHERE token_hash = $1 AND tipo = 'invitacion'`,
      [sha256(token)],
    );
    if (!t || t.usado_en || reloj.now() >= t.vence_en) throw err.dato(T.enlaceInvalido, 'ENLACE_INVALIDO');
    const e = validarClave(b?.clave);
    if (e === 'corta') throw err.dato(T.claveCorta, 'CLAVE');
    if (e === 'letraNumero') throw err.dato(T.claveLetraNumero, 'CLAVE');
    if (await clavesComprometidas.comprometida(String(b.clave))) throw err.dato(T.claveComprometida, 'CLAVE');
    const h = await hash(String(b.clave), OPCIONES_ARGON);
    await tx(async (c) => {
      await c.query('UPDATE token_un_uso SET usado_en = $2 WHERE id = $1', [t.id, reloj.now()]);
      await c.query('UPDATE usuario SET hash_clave = $2 WHERE id = $1', [t.usuario_id, h]);
      await auditar({ usuarioId: t.usuario_id, ip: req.ip }, { accion: 'Aceptación de invitación', entidad: 'usuario', entidadId: t.usuario_id, resultado: RESULTADO.exito }, c);
    });
    return { mensaje: 'Contraseña definida. Inicia sesión y configura la verificación en dos pasos', siguiente: '/login' };
  }

  /** Ficha de contacto de un paciente: lectura por personal interno auditada (TC-9.1-03). */
  @Get('pacientes/:id/contacto')
  async contacto(@Param('id') id: string, @Req() req: Request) {
    const s = await exigirRol(req, ['recepcionista', 'admin_sede', 'admin_general', 'medico'], 'Lectura de datos de paciente', 'usuario', id);
    if (!esUuid(id)) await denegar(s, 'Lectura de datos de paciente', 'usuario', id);
    const p = await uno<{ nombres: string; apellidos: string; correo: string; celular_e164: string }>(
      pool,
      `SELECT nombres, apellidos, correo, celular_e164 FROM usuario WHERE id = $1 AND rol = 'paciente'`,
      [id],
    );
    if (!p) await denegar(s, 'Lectura de datos de paciente', 'usuario', id);
    await auditar(actor(s), { accion: 'Lectura de datos de paciente', entidad: 'usuario', entidadId: id, resultado: RESULTADO.exito });
    return p;
  }
}
