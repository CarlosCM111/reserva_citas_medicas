/**
 * Punto de entrada compartido por la API y el worker: registra los manejadores de trabajos
 * de todos los módulos y expone lo que el worker necesita.
 */
import './infra/notificador';
import './agenda/agenda';
import './auditoria/auditoria';
import './reservas/retenciones';
import './reservas/pagos';
import './reservas/reembolsos';
import './reservas/citas';
import './reservas/notificaciones';
import './reservas/cambios';
import './reservas/afectadas';
import './reservas/atencion';

export { procesarVencidos } from './infra/trabajos';
export { reloj } from './infra/reloj';
export { pool, adminPool } from './infra/db';
export { migrar } from './infra/migraciones';
export { log } from './infra/log';
export { redis } from './infra/redis';
