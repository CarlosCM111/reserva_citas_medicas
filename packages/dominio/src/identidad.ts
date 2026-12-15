/**
 * Reglas puras de identidad (HU-1.1, HU-1.7; S-55, S-56, S-70, S-71, S-85, S-94, S-111).
 */

export const TIPOS_DOCUMENTO = ['CC', 'CE', 'PA'] as const;
export type TipoDocumento = (typeof TIPOS_DOCUMENTO)[number];

export function esTipoDocumento(t: unknown): t is TipoDocumento {
  return typeof t === 'string' && (TIPOS_DOCUMENTO as readonly string[]).includes(t);
}

/** Forma canónica: mayúsculas, sin espacios, guiones ni puntos (S-71). Conserva ceros a la izquierda. */
export function documentoCanonico(numero: string): string {
  return numero.replace(/[\s.\-]/g, '').toUpperCase();
}

export function documentoValido(tipo: TipoDocumento, numero: string): boolean {
  const c = documentoCanonico(numero);
  if (tipo === 'CC') return /^\d{3,10}$/.test(c);
  if (tipo === 'CE') return /^[A-Z0-9]{3,15}$/.test(c);
  return /^[A-Z0-9]{3,20}$/.test(c);
}

/**
 * Normaliza un celular colombiano a E.164 (S-94, S-111).
 * Acepta dígitos ASCII, espacios, guiones, puntos, paréntesis, un único "+" inicial seguido de 57, o el prefijo 57.
 * Devuelve null si no es un móvil +57 de 10 dígitos que empieza por 3.
 */
export function normalizarCelular(entrada: string): string | null {
  if (typeof entrada !== 'string') return null;
  const t = entrada.trim();
  if (!/^\+?[0-9 ().\-]+$/.test(t)) return null; // solo ASCII; "+" solo al inicio
  if ((t.match(/\+/g) || []).length > 1) return null;
  let dig = t.replace(/[^0-9]/g, '');
  if (t.startsWith('+')) {
    if (!dig.startsWith('57')) return null;
    dig = dig.slice(2);
  } else if (dig.length === 12 && dig.startsWith('57')) {
    dig = dig.slice(2);
  }
  if (!/^3\d{9}$/.test(dig)) return null;
  return `+57${dig}`;
}

const LETRA = /\p{L}/u;
const NOMBRE_PERMITIDO = /^[\p{L}\p{M} '\-]+$/u;

export type ErrorNombre = 'caracteres' | 'sinLetra' | 'largo' | 'vacio';

/** Valida y limpia un nombre o apellido (S-56, EC-V3-20). */
export function validarNombre(valor: unknown): { ok: true; valor: string } | { ok: false; error: ErrorNombre } {
  if (typeof valor !== 'string') return { ok: false, error: 'vacio' };
  const v = valor.trim().normalize('NFC');
  if (!v) return { ok: false, error: 'vacio' };
  if (!NOMBRE_PERMITIDO.test(v)) return { ok: false, error: 'caracteres' };
  if (!LETRA.test(v)) return { ok: false, error: 'sinLetra' };
  if ([...v].length > 60) return { ok: false, error: 'largo' };
  return { ok: true, valor: v };
}

export function correoValido(correo: unknown): boolean {
  return typeof correo === 'string' && correo.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@.]{2,}$/.test(correo.trim());
}

/** Correo normalizado para unicidad y para el contador de PAR-22 (S-102). */
export function normalizarCorreo(correo: string): string {
  return correo.trim().toLowerCase();
}

export type ErrorClave = 'corta' | 'letraNumero';

export function validarClave(clave: unknown): ErrorClave | null {
  if (typeof clave !== 'string' || clave.length < 10) return 'corta';
  if (!/\p{L}/u.test(clave) || !/\d/.test(clave)) return 'letraNumero';
  return null;
}

/** Fecha ISO "AAAA-MM-DD" válida. */
export function fechaIsoValida(f: unknown): f is string {
  if (typeof f !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(f)) return false;
  const [a, m, d] = f.split('-').map(Number);
  const dt = new Date(Date.UTC(a, m - 1, d));
  return dt.getUTCFullYear() === a && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function esBisiesto(a: number) {
  return (a % 4 === 0 && a % 100 !== 0) || a % 400 === 0;
}

/**
 * Años cumplidos en la fecha de la sede (EC-V2-01, S-85).
 * Quien nació el 29/02 cumple el 01/03 en años no bisiestos.
 */
export function edadCumplida(nacimiento: string, hoySede: string): number {
  const [an, mn, dn] = nacimiento.split('-').map(Number);
  const [ah, mh, dh] = hoySede.split('-').map(Number);
  let cumpleM = mn;
  let cumpleD = dn;
  if (mn === 2 && dn === 29 && !esBisiesto(ah)) {
    cumpleM = 3;
    cumpleD = 1;
  }
  let edad = ah - an;
  if (mh < cumpleM || (mh === cumpleM && dh < cumpleD)) edad--;
  return edad;
}

export const EDAD_MINIMA = 18;

/** Primer nombre para MSG-05 ("Hola Ana"). */
export function primerNombre(nombres: string): string {
  return nombres.trim().split(/\s+/)[0] ?? nombres;
}
