/**
 * Redis: límites de peticiones (PAR-28, PAR-30, PAR-35, RNF-008) y estado de circuit breakers.
 * Las ventanas se calculan con el reloj inyectable, así que el reloj simulado también las mueve.
 */
import Redis from 'ioredis';
import { config } from '../config';
import { reloj } from './reloj';

export const redis = new Redis(config.redisUrl, { lazyConnect: false, maxRetriesPerRequest: 2 });

/** Cuenta una petición en la ventana de 1 minuto del reloj. Devuelve true si se superó el límite. */
export async function superaLimitePorMinuto(clave: string, limite: number): Promise<boolean> {
  const minuto = Math.floor(reloj.now().getTime() / 60000);
  const k = `lim:${clave}:${minuto}`;
  const n = await redis.incr(k);
  if (n === 1) await redis.expire(k, 120);
  return n > limite;
}

/** Circuit breaker: abierto si hubo `umbral` fallos en la última `ventanaMs` (S-44, RNF-016). */
export const breaker = {
  async abierto(nombre: string, umbral = 5, ventanaMs = 60_000): Promise<boolean> {
    const ahora = reloj.now().getTime();
    const k = `cb:${nombre}`;
    // Apertura forzada hasta un instante (simulación de caída prolongada en QA)
    const hasta = Number(await redis.get(`${k}:hasta`));
    if (hasta && hasta > ahora) return true;
    await redis.zremrangebyscore(k, 0, ahora - ventanaMs);
    return (await redis.zcard(k)) >= umbral;
  },
  async fallo(nombre: string) {
    const ahora = reloj.now().getTime();
    await redis.zadd(`cb:${nombre}`, ahora, `${ahora}-${Math.random()}`);
    await redis.expire(`cb:${nombre}`, 3600);
  },
  async exito(nombre: string) {
    await redis.del(`cb:${nombre}`, `cb:${nombre}:hasta`);
  },
};
