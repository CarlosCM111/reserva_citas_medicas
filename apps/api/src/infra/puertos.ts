/**
 * Puertos de terceros (principio 3 de la arquitectura). En QA los adaptadores hablan con los
 * simuladores; el adaptador real (Twilio/Infobip, reCAPTCHA, Have I Been Pwned) se conecta detrás
 * del mismo puerto sin cambiar el dominio. No se inventan credenciales: sin configuración real,
 * el adaptador de producción no está disponible y el puerto responde como proveedor caído.
 */
import { createHash } from 'node:crypto';
import { config } from '../config';
import { breaker } from './redis';
import { log } from './log';

const TIMEOUT_VERIFICADOR_MS = Number(process.env.VERIFICADOR_TIMEOUT_MS ?? 10_000);

async function postJson(url: string, cuerpo: unknown, timeoutMs: number): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(cuerpo),
    signal: AbortSignal.timeout(timeoutMs),
  });
}

export type ResultadoEnvio = 'enviado' | 'fallo';

/** Puerto Verificador: envía un código por SMS o voz (RF-008, RNF-016). */
export const verificador = {
  async disponible(canal: 'sms' | 'voz'): Promise<boolean> {
    return !(await breaker.abierto(`verificador:${canal}`));
  },
  async enviarCodigo(canal: 'sms' | 'voz', numero: string, codigo: string): Promise<ResultadoEnvio> {
    if (await breaker.abierto(`verificador:${canal}`)) return 'fallo';
    try {
      const r = await postJson(
        `${config.simuladoresUrl}/${canal}/enviar`,
        { numero, texto: `MediReserva: tu código es ${codigo}. Vence en pocos minutos.`, codigo },
        TIMEOUT_VERIFICADOR_MS,
      );
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      await breaker.exito(`verificador:${canal}`);
      return 'enviado';
    } catch (e) {
      log.warn('verificador_fallo', { canal, error: String((e as Error).message) });
      await breaker.fallo(`verificador:${canal}`);
      return 'fallo';
    }
  },
};

/** Puerto Captcha (S-47, S-102). */
export const captcha = {
  async valido(token: unknown): Promise<boolean> {
    if (typeof token !== 'string' || !token) return false;
    try {
      const r = await postJson(`${config.simuladoresUrl}/captcha/verificar`, { token }, 5000);
      if (!r.ok) return false;
      return ((await r.json()) as { valido: boolean }).valido === true;
    } catch {
      return false;
    }
  },
};

/** Puerto de contraseñas comprometidas con k-anonimato (prefijo SHA-1 de 5 caracteres). */
export const clavesComprometidas = {
  async comprometida(clave: string): Promise<boolean> {
    const h = createHash('sha1').update(clave).digest('hex').toUpperCase();
    const prefijo = h.slice(0, 5);
    const sufijo = h.slice(5);
    try {
      const r = await fetch(`${config.simuladoresUrl}/pwned/range/${prefijo}`, { signal: AbortSignal.timeout(3000) });
      if (!r.ok) return false;
      const texto = await r.text();
      return texto.split('\n').some((l) => l.split(':')[0].trim().toUpperCase() === sufijo);
    } catch {
      // Si el servicio no responde, no se bloquea el registro (se registra en logs).
      log.warn('pwned_no_disponible');
      return false;
    }
  },
};
