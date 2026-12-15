import { createHash, randomBytes, randomInt } from 'node:crypto';

/** UUID v7 (identificadores públicos ordenables en el tiempo, CV-RNF-003-04). */
export function uuid7(ms = Date.now()): string {
  const b = randomBytes(16);
  b[0] = (ms / 2 ** 40) & 0xff;
  b[1] = (ms / 2 ** 32) & 0xff;
  b[2] = (ms >>> 24) & 0xff;
  b[3] = (ms >>> 16) & 0xff;
  b[4] = (ms >>> 8) & 0xff;
  b[5] = ms & 0xff;
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const tokenAleatorio = () => randomBytes(32).toString('base64url');
export const codigoSeisDigitos = () => String(randomInt(0, 1_000_000)).padStart(6, '0');
export const esUuid = (s: unknown): s is string =>
  typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

export const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));
