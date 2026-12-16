/**
 * Puerto EPS (HU-5.3, HU-6.2, HU-6.3; RF-003, RF-014, RNF-004, S-27, S-36, S-44, S-55).
 * En QA apunta al simulador; el adaptador real de cada EPS se conecta detrás de este mismo puerto
 * cuando exista su contrato (no se inventan credenciales ni formatos).
 */
import { config } from '../config';
import { breaker } from './redis';
import { log } from './log';

export const EPS_URL = process.env.EPS_URL ?? `${config.simuladoresUrl}/eps`;

export type ResultadoCobertura =
  | { tipo: 'ok'; afiliado: boolean; activo: boolean; cubre: boolean }
  | { tipo: 'sin_respuesta' }
  | { tipo: 'breaker' };

/**
 * Documento que se envía a la EPS (S-55): CC solo dígitos (sin puntos ni espacios, conserva ceros a la izquierda);
 * CE y PA en mayúsculas, sin espacios, conservando guiones y puntos.
 */
export function documentoParaEps(tipo: string, original: string): string {
  const s = (original ?? '').trim();
  if (tipo === 'CC') return s.replace(/[^\d]/g, '');
  return s.replace(/\s+/g, '').toUpperCase();
}

/** "CC ******4050" (S-36): nunca se muestra el documento completo. */
export function documentoEnmascarado(tipo: string, documento: string): string {
  return `${tipo} ******${documento.slice(-4)}`;
}

async function llamar(ruta: string, cuerpo: unknown, timeoutMs: number): Promise<Response> {
  return fetch(`${EPS_URL}${ruta}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(cuerpo),
    signal: AbortSignal.timeout(timeoutMs),
  });
}

export const eps = {
  /** Cobertura de la afiliación. Con el circuit breaker abierto no se consulta (S-44). Respuesta tardía: se descarta. */
  async cobertura(d: { documento: string; tipo: string; eps: string; especialidad: string }, timeoutMs: number): Promise<ResultadoCobertura> {
    const nombre = `eps:${d.eps}`;
    if (await breaker.abierto(nombre)) return { tipo: 'breaker' };
    try {
      const r = await llamar('/cobertura', d, timeoutMs);
      if (!r.ok) {
        await breaker.fallo(nombre);
        return { tipo: 'sin_respuesta' };
      }
      const j = (await r.json()) as { afiliado: boolean; activo: boolean; cubre: boolean };
      await breaker.exito(nombre);
      return { tipo: 'ok', ...j };
    } catch (e) {
      log.warn('eps_sin_respuesta', { eps: d.eps, error: (e as Error).name });
      await breaker.fallo(nombre);
      return { tipo: 'sin_respuesta' };
    }
  },

  /** Autorización previa vigente para la fecha de la cita (S-27). null si la EPS no responde. */
  async autorizacionValida(d: { numero: string; fecha: string; eps: string; documento: string }, timeoutMs: number): Promise<boolean | null> {
    const nombre = `eps:${d.eps}`;
    if (await breaker.abierto(nombre)) return null;
    try {
      const r = await llamar('/autorizaciones/validar', d, timeoutMs);
      if (!r.ok) {
        await breaker.fallo(nombre);
        return null;
      }
      return !!((await r.json()) as { valida: boolean }).valida;
    } catch {
      await breaker.fallo(nombre);
      return null;
    }
  },

  /** Informa la anulación de una autorización. true si la EPS la confirmó. */
  async anular(d: { numero: string; eps: string; motivo: string }, timeoutMs: number): Promise<boolean> {
    try {
      const r = await llamar('/autorizaciones/anular', d, timeoutMs);
      return r.ok && !!((await r.json()) as { anulada: boolean }).anulada;
    } catch {
      return false;
    }
  },
};
