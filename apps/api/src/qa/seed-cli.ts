/** Comando seed:qa (servicio `seed` de Docker Compose). */
import { migrar } from '../infra/migraciones';
import { sembrar } from './seed';
import { adminPool, pool } from '../infra/db';
import { redis } from '../infra/redis';
import '../runtime';

(async () => {
  const t0 = Date.now();
  await migrar();
  const r = await sembrar();
  await redis.flushdb();
  console.log(JSON.stringify({ evento: 'seed_qa_listo', reloj: r.reloj, ms: Date.now() - t0 }));
  await Promise.all([adminPool().end(), pool.end(), redis.quit()]);
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
