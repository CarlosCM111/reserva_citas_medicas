/**
 * Puerto Pasarela de pagos (RF-003, RF-011, S-08, S-11). En QA el adaptador habla con el simulador
 * (Wompi simulado). El adaptador real se conecta detrás de este mismo puerto con credenciales del
 * comercio en Secrets Manager; sin ellas no hay adaptador real y la pasarela se trata como caída.
 * MediReserva nunca recibe el número de tarjeta: solo el token de los campos alojados.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../config';
import { breaker } from './redis';
import { log } from './log';

export const PASARELA_URL = process.env.PASARELA_URL ?? `${config.simuladoresUrl}/pasarela`;
const SECRETO = process.env.SECRETO_WEBHOOK_PASARELA ?? (config.modo === 'qa' ? 'secreto-de-prueba-solo-qa' : '');

export type EstadoTx = 'PENDING' | 'APPROVED' | 'DECLINED' | 'VOIDED' | 'ERROR';
export interface Tx {
  id: string;
  referencia: string;
  estado: EstadoTx;
  monto: number;
  ultimos4: string;
  franquicia: string;
  urlDesafio?: string;
  desafio?: { abierto: boolean; resultado?: string };
}

export type ResultadoCrear = { tipo: 'ok'; tx: Tx } | { tipo: 'sin_respuesta' } | { tipo: 'no_disponible' };

async function llamar(metodo: string, ruta: string, cuerpo?: unknown, timeoutMs = 10_000): Promise<Response> {
  return fetch(`${PASARELA_URL}${ruta}`, {
    method: metodo,
    headers: cuerpo === undefined ? undefined : { 'content-type': 'application/json' },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    signal: AbortSignal.timeout(timeoutMs),
  });
}

export const pasarela = {
  disponible: async () => !(await breaker.abierto('pasarela')),

  /** Crea el intento (el "envío" de S-67). Sin respuesta en PAR-07 → sin_respuesta (HU-5.4). */
  async crear(d: { token: string; monto: number; referencia: string; llave: string; fechaOperacion: string }, timeoutMs: number): Promise<ResultadoCrear> {
    try {
      const r = await llamar('POST', '/transacciones', { token: d.token, monto: d.monto, referencia: d.referencia, llaveIdempotencia: d.llave, fechaOperacion: d.fechaOperacion }, timeoutMs);
      if (r.status >= 500) {
        await breaker.fallo('pasarela');
        return { tipo: 'no_disponible' };
      }
      if (!r.ok) {
        log.warn('pasarela_rechazo_peticion', { estado: r.status });
        return { tipo: 'ok', tx: { id: '', referencia: d.referencia, estado: 'DECLINED', monto: d.monto, ultimos4: '', franquicia: '' } };
      }
      await breaker.exito('pasarela');
      return { tipo: 'ok', tx: (await r.json()) as Tx };
    } catch (e) {
      const nombre = (e as Error).name;
      if (nombre === 'TimeoutError' || nombre === 'AbortError') return { tipo: 'sin_respuesta' };
      await breaker.fallo('pasarela');
      return { tipo: 'no_disponible' };
    }
  },

  /** Consulta por referencia o id de transacción. null si la pasarela no responde. */
  async consultar(referencia: string): Promise<Tx | 'no_existe' | null> {
    try {
      const r = await llamar('GET', `/transacciones/${encodeURIComponent(referencia)}`, undefined, 5000);
      if (r.status === 404) return 'no_existe';
      if (!r.ok) return null;
      return (await r.json()) as Tx;
    } catch {
      return null;
    }
  },

  async anular(txId: string): Promise<Tx | null> {
    try {
      const r = await llamar('POST', `/transacciones/${encodeURIComponent(txId)}/anular`, {}, 5000);
      return r.ok ? ((await r.json()) as Tx) : null;
    } catch {
      return null;
    }
  },

  /** Reembolso sobre la transacción original, con llave de idempotencia (HU-6.4). */
  async reembolsar(txId: string, monto: number, llave: string): Promise<boolean> {
    try {
      const r = await llamar('POST', `/transacciones/${encodeURIComponent(txId)}/reembolsos`, { monto, llaveIdempotencia: llave }, 10_000);
      return r.ok;
    } catch {
      return false;
    }
  },

  /** Reporte diario de cobros aprobados (conciliación de las 02:00). */
  async reporte(fecha: string): Promise<{ id: string; referencia: string; estado: string; monto: number; ultimos4: string }[] | null> {
    try {
      const r = await llamar('GET', `/reporte?fecha=${fecha}`, undefined, 10_000);
      return r.ok ? ((await r.json()) as any[]) : null;
    } catch {
      return null;
    }
  },

  /** Firma HMAC-SHA256 de "<marca>.<cuerpo>" (S-78). */
  firmaValida(cuerpo: unknown, marca: string, firma: string): boolean {
    if (!SECRETO || !marca || !firma) return false;
    const esperada = createHmac('sha256', SECRETO).update(`${marca}.${JSON.stringify(cuerpo)}`).digest('hex');
    const a = Buffer.from(esperada);
    const b = Buffer.from(String(firma));
    return a.length === b.length && timingSafeEqual(a, b);
  },
};
