import { isIP } from 'node:net';
import { pool, uno } from '../infra/db';

/** Devuelve la sede cuya lista de IP públicas contiene la IP del cliente (PAR-35, S-81). */
export async function ipDeSede(ip: string): Promise<string | null> {
  if (!isIP(ip)) return null;
  const r = await uno<{ sede_id: string }>(pool, 'SELECT sede_id FROM sede_ip WHERE cidr >>= $1::inet LIMIT 1', [ip]);
  return r?.sede_id ?? null;
}
