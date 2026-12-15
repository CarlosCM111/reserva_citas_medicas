/**
 * IP públicas de las sedes con rango acotado (HU-2.1, S-81, S-107, MSG-11, MSG-12).
 */
import { isIP } from 'node:net';

export type ResultadoIp = { ok: true; ip: string; prefijo: number; version: 4 | 6 } | { ok: false; error: 'MSG-11' | 'MSG-12' };

export function validarIpSede(entrada: unknown): ResultadoIp {
  if (typeof entrada !== 'string') return { ok: false, error: 'MSG-12' };
  const [ip, pref, ...resto] = entrada.trim().split('/');
  if (resto.length) return { ok: false, error: 'MSG-12' };
  const v = isIP(ip);
  if (v === 0) return { ok: false, error: 'MSG-12' };
  const max = v === 4 ? 32 : 128;
  let prefijo = max;
  if (pref !== undefined) {
    if (!/^\d{1,3}$/.test(pref) || +pref > max) return { ok: false, error: 'MSG-12' };
    prefijo = +pref;
  }
  if ((v === 4 && prefijo < 28) || (v === 6 && prefijo < 64)) return { ok: false, error: 'MSG-11' };
  return { ok: true, ip, prefijo, version: v as 4 | 6 };
}
