/**
 * Worker de MediReserva: procesos programados y cola de trabajos (sección 9 del plan).
 * Usa el mismo código de dominio y los mismos manejadores que la API, y lee el mismo reloj.
 */
import { log, migrar, procesarVencidos } from '@medireserva/api';

const INTERVALO_MS = Number(process.env.INTERVALO_WORKER_MS ?? 1000);
let activo = true;

async function ciclo() {
  while (activo) {
    try {
      const n = await procesarVencidos();
      if (n) log.info('worker_trabajos', { ejecutados: n });
    } catch (e) {
      log.error('worker_error', { error: String((e as Error)?.stack ?? e) });
    }
    await new Promise((r) => setTimeout(r, INTERVALO_MS));
  }
}

async function main() {
  await migrar();
  log.info('worker_listo', { intervaloMs: INTERVALO_MS });
  // Archivo de latido para el chequeo de salud del contenedor
  const fs = await import('node:fs');
  setInterval(() => fs.writeFileSync('/tmp/worker-vivo', String(Date.now())), 5000).unref();
  fs.writeFileSync('/tmp/worker-vivo', String(Date.now()));
  await ciclo();
}

process.on('SIGTERM', () => {
  activo = false;
  setTimeout(() => process.exit(0), 2000);
});

main().catch((e) => {
  log.error('worker_no_inicio', { error: String(e?.stack ?? e) });
  process.exit(1);
});
