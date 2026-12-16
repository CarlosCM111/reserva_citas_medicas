/** Datos y controles para los casos de reserva y pago (incremento 2). */
import type { Page } from '@playwright/test';
import { expect, SIM, sql, apiQa } from './entorno';

export const TARJETA = { aprobada: '4111111111111111', fondos: '4000000000009995', tresDS: '4000000000003220' };

/** Crea turnos Libres (hora de Bogotá, "2026-12-18T09:00") para un médico, sede y especialidad. */
export async function crearTurnos(medico: string, sede: string, especialidad: string, inicios: string[], duracion = 20): Promise<string[]> {
  const [m] = await sql(`SELECT id FROM medico WHERE nombre ILIKE $1`, [`%${medico}%`]);
  const [s] = await sql(`SELECT id FROM sede WHERE nombre = $1`, [sede]);
  const [e] = await sql(`SELECT id FROM especialidad WHERE nombre = $1`, [especialidad]);
  await sql(`INSERT INTO medico_especialidad_sede VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [m.id, e.id, s.id]);
  const filas = await sql<{ id: string }>(
    `INSERT INTO turno (id, medico_id, sede_id, especialidad_id, inicio, fin)
     SELECT gen_random_uuid(), $1, $2, $3, (i::timestamp AT TIME ZONE 'America/Bogota'), (i::timestamp AT TIME ZONE 'America/Bogota') + make_interval(mins => $5)
     FROM unnest($4::text[]) WITH ORDINALITY AS u(i, n) ORDER BY n RETURNING id`,
    [m.id, s.id, e.id, inicios, duracion],
  );
  return filas.map((f) => f.id);
}

export async function crearMedico(nombre: string, sede: string, especialidad: string) {
  await sql(`INSERT INTO medico (id, nombre) VALUES (gen_random_uuid(), $1)`, [nombre]);
  return crearTurnos(nombre, sede, especialidad, []);
}

async function simPost(ruta: string, cuerpo: unknown = {}) {
  return (await fetch(`${SIM}${ruta}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cuerpo) })).json();
}
export const pasarela = {
  control: (c: Record<string, unknown>) => simPost('/control/pasarela', c),
  desafio: (txId: string, resultado: string, cobrar = true) => simPost(`/control/pasarela/desafio/${txId}`, { resultado, cobrar }),
  forzar: (txId: string, c: Record<string, unknown>) => simPost(`/control/pasarela/transacciones/${txId}`, c),
  agregarReporte: (c: Record<string, unknown>) => simPost('/control/pasarela/reporte', c),
  transacciones: async (): Promise<any[]> => (await fetch(`${SIM}/control/pasarela/transacciones`)).json(),
  estado: () => simPost('/control/pasarela', {}),
};
export async function ultimaTx() {
  const ts = await pasarela.transacciones();
  return ts.at(-1);
}
export async function marcaSimulada(desfase = 0) {
  const r = await apiQa('GET', '/qa/reloj');
  return Math.floor(new Date(r.body.utc).getTime() / 1000) + desfase;
}
export const estadoTurno = async (id: string) => (await sql(`SELECT estado FROM turno WHERE id = $1`, [id]))[0].estado as string;

/** Busca Dermatología en el buscador (sin sede salvo que se indique). */
export async function buscar(page: Page, o: { especialidad?: string; sede?: string; medico?: string; desde?: string; hasta?: string } = {}) {
  if (!page.url().includes('/buscar')) await page.goto('/buscar');
  await expect(page.getByRole('button', { name: 'Buscar', exact: true })).toBeEnabled();
  await page.getByLabel('Especialidad').selectOption({ label: o.especialidad ?? 'Dermatología' });
  if (o.sede) await page.getByLabel('Sede').selectOption({ label: o.sede });
  if (o.medico !== undefined) await page.getByLabel('Médico (opcional)').fill(o.medico);
  if (o.desde) await page.getByLabel('Desde').fill(o.desde);
  if (o.hasta) await page.getByLabel('Hasta').fill(o.hasta);
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
}

/** Llena la tarjeta en el formulario de pago y pulsa "Pagar". */
export async function pagarEnPantalla(page: Page, numero: string) {
  await page.getByLabel('Número de la tarjeta').fill(numero);
  await page.getByLabel('Vencimiento (MM/AA)').fill('12/29');
  await page.getByLabel('Código de seguridad').fill('123');
  await page.getByRole('button', { name: 'Pagar' }).click();
}
