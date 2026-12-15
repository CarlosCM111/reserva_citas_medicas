/**
 * Sesiones y autorización centralizada (RF-008, RF-009, PAR-23, principio 6).
 * Cookie httpOnly SameSite=strict (o cabecera Authorization: Bearer para clientes de API).
 * La expiración por inactividad se mide con el reloj inyectable.
 */
import type { Request, Response } from 'express';
import { T } from '@medireserva/mensajes';
import { pool, q, uno, Db } from './db';
import { reloj } from './reloj';
import { sha256, tokenAleatorio, uuid7 } from './util';
import { err } from './errores';
import { par } from './parametros';
import { auditar } from './auditoria';
import { RESULTADO } from '@medireserva/mensajes';

export type Rol = 'paciente' | 'medico' | 'recepcionista' | 'admin_sede' | 'admin_general';
export const INTERNOS: Rol[] = ['medico', 'recepcionista', 'admin_sede', 'admin_general'];
export const COOKIE = 'mr_sesion';

export interface SesionActiva {
  sesionId: string;
  usuarioId: string;
  rol: Rol;
  correo: string;
  nombres: string;
  mfaOk: boolean;
  sedes: string[];
  medicoId: string | null;
  ip: string;
}

export function ipDe(req: Request): string {
  return (req.ip ?? '').replace(/^::ffff:/, '');
}

export async function crearSesion(db: Db, usuarioId: string, mfaOk: boolean, ip: string): Promise<string> {
  const token = tokenAleatorio();
  const ahora = reloj.now();
  await db.query(
    `INSERT INTO sesion (id, token_hash, usuario_id, creada_en, ultimo_uso, mfa_ok, ip) VALUES ($1,$2,$3,$4,$4,$5,$6)`,
    [uuid7(ahora.getTime()), sha256(token), usuarioId, ahora, mfaOk, ip],
  );
  return token;
}

export function ponerCookie(res: Response, token: string) {
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'strict', secure: process.env.COOKIE_SEGURA === '1', path: '/' });
}

export function quitarCookie(res: Response) {
  res.clearCookie(COOKIE, { path: '/' });
}

function tokenDe(req: Request): string | null {
  const h = req.headers.authorization;
  if (h?.startsWith('Bearer ')) return h.slice(7);
  return (req as Request & { cookies?: Record<string, string> }).cookies?.[COOKIE] ?? null;
}

export async function revocarSesiones(db: Db, usuarioId: string) {
  await db.query('UPDATE sesion SET revocada_en = $2 WHERE usuario_id = $1 AND revocada_en IS NULL', [usuarioId, reloj.now()]);
}

/**
 * Devuelve la sesión activa o lanza 401. Con `permitirSinMfa` admite la sesión del personal
 * interno que aún no configuró o no validó la MFA (solo para /mfa/*).
 */
export async function sesion(req: Request, opciones: { permitirSinMfa?: boolean } = {}): Promise<SesionActiva> {
  const cache = (req as Request & { _sesion?: SesionActiva })._sesion;
  if (cache) return cache;
  const token = tokenDe(req);
  if (!token) throw err.sesion();
  const s = await uno<{
    id: string;
    usuario_id: string;
    ultimo_uso: Date;
    mfa_ok: boolean;
    revocada_en: Date | null;
    rol: Rol;
    correo: string;
    nombres: string;
    activo: boolean;
    medico_id: string | null;
  }>(
    pool,
    `SELECT s.id, s.usuario_id, s.ultimo_uso, s.mfa_ok, s.revocada_en, u.rol, u.correo, u.nombres, u.activo, m.id AS medico_id
     FROM sesion s JOIN usuario u ON u.id = s.usuario_id LEFT JOIN medico m ON m.usuario_id = u.id
     WHERE s.token_hash = $1`,
    [sha256(token)],
  );
  if (!s || s.revocada_en || !s.activo) throw err.sesion();
  const ahora = reloj.now();
  const inactividadMin = await par(pool, s.rol === 'paciente' ? 'PAR-23paciente' : 'PAR-23interno');
  if (ahora.getTime() - s.ultimo_uso.getTime() >= inactividadMin * 60_000) {
    await pool.query('UPDATE sesion SET revocada_en = $2 WHERE id = $1', [s.id, ahora]);
    throw err.sesion(T.sesionRequerida, 'SESION_VENCIDA');
  }
  if (INTERNOS.includes(s.rol) && !s.mfa_ok && !opciones.permitirSinMfa) throw err.sesion(T.mfaRequerida, 'MFA_REQUERIDA');
  await pool.query('UPDATE sesion SET ultimo_uso = $2 WHERE id = $1', [s.id, ahora]);
  const sedes = (await q<{ sede_id: string }>(pool, 'SELECT sede_id FROM asignacion_sede WHERE usuario_id = $1', [s.usuario_id])).map(
    (r) => r.sede_id,
  );
  const r: SesionActiva = {
    sesionId: s.id,
    usuarioId: s.usuario_id,
    rol: s.rol,
    correo: s.correo,
    nombres: s.nombres,
    mfaOk: s.mfa_ok,
    sedes,
    medicoId: s.medico_id,
    ip: ipDe(req),
  };
  (req as Request & { _sesion?: SesionActiva })._sesion = r;
  return r;
}

/** Exige uno de los roles; si no, 403 auditado con resultado "Denegado". El cuerpo no revela si el recurso existe. */
export async function exigirRol(req: Request, roles: Rol[], accion: string, entidad?: string, entidadId?: string): Promise<SesionActiva> {
  const s = await sesion(req);
  if (!roles.includes(s.rol)) await denegar(s, accion, entidad, entidadId);
  return s;
}

export async function denegar(s: SesionActiva, accion: string, entidad?: string, entidadId?: string | null, mensaje?: string): Promise<never> {
  await auditar(
    { usuarioId: s.usuarioId, rol: s.rol, ip: s.ip },
    { accion, entidad, entidadId: entidadId ?? null, resultado: RESULTADO.denegado },
  );
  throw err.permiso(mensaje);
}

export function actor(s: SesionActiva) {
  return { usuarioId: s.usuarioId, rol: s.rol, ip: s.ip };
}
