/**
 * Reloj inyectable (T-0.2, RNF-015, RNF-018 CV-01).
 * En producción devuelve la hora del sistema. En QA lee el estado guardado en PostgreSQL
 * (tabla reloj_qa), que POST /qa/reloj fija o avanza; así API y worker ven la misma hora.
 */
import { Db, uno } from './db';
import { esQa } from '../config';

interface EstadoReloj {
  baseSimulada: number;
  baseReal: number;
  congelado: boolean;
}

class Reloj {
  private estado: EstadoReloj | null = null;

  /** Hora actual (UTC). */
  now(): Date {
    if (!esQa() || !this.estado) return new Date();
    const e = this.estado;
    return new Date(e.congelado ? e.baseSimulada : e.baseSimulada + (Date.now() - e.baseReal));
  }

  /** Relee el estado simulado. Se llama al inicio de cada petición y en cada ciclo del worker. */
  async refrescar(db: Db): Promise<void> {
    if (!esQa()) return;
    const r = await uno<{ base_simulada: Date; base_real: Date; congelado: boolean }>(
      db,
      'SELECT base_simulada, base_real, congelado FROM reloj_qa WHERE id = 1',
    );
    this.estado = r
      ? { baseSimulada: r.base_simulada.getTime(), baseReal: r.base_real.getTime(), congelado: r.congelado }
      : null;
  }

  establecerLocal(e: EstadoReloj | null) {
    this.estado = e;
  }
}

export const reloj = new Reloj();
