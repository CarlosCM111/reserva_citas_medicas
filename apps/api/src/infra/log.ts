/**
 * Logs JSON con ID de correlación y filtro de datos sensibles (T-0.6, RNF-007, RNF-013).
 * Rechaza patrones de PAN (Luhn), CVV, contraseñas y tokens antes de escribir.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

export const contexto = new AsyncLocalStorage<{ correlacion: string }>();

const CLAVES_SENSIBLES = /(clave|password|contrase|token|secreto|cvv|codigo|hash|authorization|cookie)/i;

function luhn(n: string): boolean {
  let s = 0;
  let alt = false;
  for (let i = n.length - 1; i >= 0; i--) {
    let d = +n[i];
    if (alt) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    s += d;
    alt = !alt;
  }
  return s % 10 === 0;
}

export function enmascararPan(texto: string): string {
  return texto.replace(/\b(?:\d[ -]?){13,19}\b/g, (m) => {
    const dig = m.replace(/\D/g, '');
    return dig.length >= 13 && luhn(dig) ? '[PAN-FILTRADO]' : m;
  });
}

export function limpiar(valor: unknown, profundidad = 0): unknown {
  if (profundidad > 5) return '[...]';
  if (typeof valor === 'string') return enmascararPan(valor);
  if (Array.isArray(valor)) return valor.map((v) => limpiar(v, profundidad + 1));
  if (valor && typeof valor === 'object') {
    const r: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(valor)) r[k] = CLAVES_SENSIBLES.test(k) ? '[FILTRADO]' : limpiar(v, profundidad + 1);
    return r;
  }
  return valor;
}

function escribir(nivel: string, evento: string, datos: Record<string, unknown> = {}) {
  const linea = {
    t: new Date().toISOString(),
    nivel,
    evento,
    correlacion: contexto.getStore()?.correlacion,
    ...(limpiar(datos) as object),
  };
  process.stdout.write(JSON.stringify(linea) + '\n');
}

export const log = {
  info: (e: string, d?: Record<string, unknown>) => escribir('info', e, d),
  warn: (e: string, d?: Record<string, unknown>) => escribir('warn', e, d),
  error: (e: string, d?: Record<string, unknown>) => escribir('error', e, d),
};
