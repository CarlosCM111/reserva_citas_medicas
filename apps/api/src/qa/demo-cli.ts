/**
 * Comando demo (servicio `demo` de Docker Compose): deja el entorno listo para usarlo a mano.
 * Siembra los datos de la sección 14.3 (como seed:qa) y además publica horarios y turnos para
 * todas las combinaciones médico, especialidad y sede, con médicos y tarifas en Sede Centro.
 * El reloj queda en la hora real y avanzando (no congelado como en las pruebas).
 * La semilla de pruebas no cambia: los casos automáticos siguen creando su propia agenda.
 */
import { migrar } from '../infra/migraciones';
import { sembrar } from './seed';
import { adminPool, pool, q } from '../infra/db';
import { redis } from '../infra/redis';
import { reloj } from '../infra/reloj';
import { uuid7 } from '../infra/util';
import { generarParaPlantilla } from '../agenda/agenda';
import { fechaSede } from '@medireserva/dominio';
import '../runtime';

/** Médicos sin cuenta que cubren Sede Centro (en la semilla de pruebas la sede no tiene agenda). */
const MEDICOS_CENTRO = [
  { nombre: 'Dra. Camila Rojas', especialidad: 'Medicina general' },
  { nombre: 'Dr. Felipe Mora', especialidad: 'Medicina general' },
  { nombre: 'Dra. Sofía Herrera', especialidad: 'Dermatología' },
  { nombre: 'Dr. Julián Castro', especialidad: 'Pediatría' },
];

/** Tarifas que faltan en la semilla para poder pagar en cada sede. */
const TARIFAS_DEMO = [
  { especialidad: 'Medicina general', sede: 'Sede Centro', valor: 60000 },
  { especialidad: 'Dermatología', sede: 'Sede Centro', valor: 85000 },
  { especialidad: 'Pediatría', sede: 'Sede Centro', valor: 70000 },
  { especialidad: 'Pediatría', sede: 'Sede Sur', valor: 70000 },
];

/** Bloques semanales: un médico con varias combinaciones atiende cada una en un bloque distinto (sin solapes). */
const LV = [1, 2, 3, 4, 5];
const BLOQUES = [
  LV.map((d) => ({ diaSemana: d, inicio: '08:00', fin: '12:00' })),
  LV.map((d) => ({ diaSemana: d, inicio: '14:00', fin: '18:00' })),
  [{ diaSemana: 6, inicio: '08:00', fin: '12:00' }],
];

(async () => {
  const t0 = Date.now();
  await migrar();
  // Entorno de uso manual (compose.manual.yaml): la demo se carga una sola vez y luego los datos se conservan.
  if (process.env.DEMO_SOLO_SI_VACIO === '1') {
    const n = (await adminPool().query('SELECT count(*)::int AS n FROM usuario')).rows[0].n;
    if (n > 0) {
      await adminPool().query('UPDATE reloj_qa SET base_simulada = now(), base_real = now(), congelado = false WHERE id = 1');
      console.log(JSON.stringify({ evento: 'demo_ya_cargada', usuarios: n }));
      await Promise.all([adminPool().end(), pool.end(), redis.quit()]);
      process.exit(0);
    }
  }
  await sembrar();
  // Para uso manual el reloj sigue la hora real (la semilla de pruebas lo congela en 15/12/2026 10:00):
  // así "hoy" coincide con el calendario de quien lo usa y no se ofrecen turnos ya pasados.
  await adminPool().query('UPDATE reloj_qa SET base_simulada = now(), base_real = now(), congelado = false WHERE id = 1');
  await reloj.refrescar(adminPool());
  const ahora = reloj.now();
  const hoy = fechaSede(ahora);

  const c = await adminPool().connect();
  await c.query('BEGIN');
  const turnos = await (async () => {
    const sede = async (n: string) => (await q<{ id: string }>(c, 'SELECT id FROM sede WHERE nombre = $1', [n]))[0].id;
    const esp = async (n: string) => (await q<{ id: string }>(c, 'SELECT id FROM especialidad WHERE nombre = $1', [n]))[0].id;
    for (const t of TARIFAS_DEMO) {
      await c.query('INSERT INTO tarifa (id, especialidad_id, sede_id, valor, vigente_desde) VALUES ($1,$2,$3,$4,$5)', [uuid7(), await esp(t.especialidad), await sede(t.sede), t.valor, '2026-01-01']);
    }
    const centro = await sede('Sede Centro');
    for (const m of MEDICOS_CENTRO) {
      const id = uuid7();
      await c.query('INSERT INTO medico (id, usuario_id, nombre) VALUES ($1,NULL,$2)', [id, m.nombre]);
      await c.query('INSERT INTO medico_especialidad_sede VALUES ($1,$2,$3)', [id, await esp(m.especialidad), centro]);
    }
    const combos = await q<{ medico_id: string; especialidad_id: string; sede_id: string }>(
      c,
      'SELECT medico_id, especialidad_id, sede_id FROM medico_especialidad_sede ORDER BY medico_id, sede_id, especialidad_id',
    );
    const usados: Record<string, number> = {};
    let total = 0;
    for (const x of combos) {
      const k = usados[x.medico_id] ?? 0;
      usados[x.medico_id] = k + 1;
      if (k >= BLOQUES.length) continue;
      const p = {
        id: uuid7(),
        medico_id: x.medico_id,
        sede_id: x.sede_id,
        especialidad_id: x.especialidad_id,
        duracion: 20,
        vigente_desde: hoy,
        franjas: BLOQUES[k],
        version: 1,
      };
      await c.query(
        `INSERT INTO plantilla_horario (id, medico_id, sede_id, especialidad_id, duracion, vigente_desde, franjas, version, actualizado_en)
         VALUES ($1,$2,$3,$4,$5,$6,$7,1,$8)`,
        [p.id, p.medico_id, p.sede_id, p.especialidad_id, p.duracion, p.vigente_desde, JSON.stringify(p.franjas), ahora],
      );
      total += await generarParaPlantilla(c, p);
    }
    return total;
  })().catch(async (e) => {
    await c.query('ROLLBACK');
    throw e;
  });
  await c.query('COMMIT');
  c.release();

  await redis.flushdb();
  console.log(JSON.stringify({ evento: 'demo_listo', reloj: ahora.toISOString(), turnos, ms: Date.now() - t0 }));
  await Promise.all([adminPool().end(), pool.end(), redis.quit()]);
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
