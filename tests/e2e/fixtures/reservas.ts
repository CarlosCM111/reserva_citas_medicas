/** Datos y controles para los casos de reserva y pago (incremento 2). */
import type { Page } from '@playwright/test';
import { expect, SIM, sql, apiQa, qa } from './entorno';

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

async function simPost(ruta: string, cuerpo: unknown = {}): Promise<any> {
  return (await fetch(`${SIM}${ruta}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cuerpo) })).json();
}
export const pasarela = {
  control: (c: Record<string, unknown>) => simPost('/control/pasarela', c),
  desafio: (txId: string, resultado: string, cobrar = true) => simPost(`/control/pasarela/desafio/${txId}`, { resultado, cobrar }),
  forzar: (txId: string, c: Record<string, unknown>) => simPost(`/control/pasarela/transacciones/${txId}`, c),
  agregarReporte: (c: Record<string, unknown>) => simPost('/control/pasarela/reporte', c),
  transacciones: async (): Promise<any[]> => (await (await fetch(`${SIM}/control/pasarela/transacciones`)).json()) as any[],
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
  // Con 3-D Secure se espera a estar en la página del banco: así el servidor registró el intento antes de mover el reloj
  if (numero === TARJETA.tresDS) await expect(page.getByRole('heading', { name: 'Banco de pruebas' })).toBeVisible();
  else await expect(page.getByRole('button', { name: 'Pagar' })).toHaveCount(0).catch(() => undefined);
}

// ---------------------------------------------------------------- Incremento 3

export const simEps = {
  control: (c: Record<string, unknown>) => simPost('/control/eps', c),
  estado: async (): Promise<{ consultas: any[]; validaciones: any[]; anulaciones: any[] }> => (await (await fetch(`${SIM}/control/eps`)).json()) as any,
};

async function tokenTarjeta(numero: string): Promise<string> {
  return (await simPost('/pasarela/tokens', { numero })).token;
}

/** Cita pagada por API (para preparar datos de las pantallas de cancelar y reprogramar). */
export async function citaPagadaApi(correo: string, turnoId: string): Promise<{ citaId: string; codigo: string }> {
  const tk = await qa.sesionApi(correo);
  const r = await apiQa('POST', '/retenciones', { turnoId }, tk);
  const p = await apiQa('POST', `/retenciones/${r.body.id}/pagos`, { token: await tokenTarjeta(TARJETA.aprobada) }, tk);
  expect(p.body.estado).toBe('Aprobado');
  const [c] = await sql(`SELECT id, codigo FROM cita WHERE retencion_id = $1`, [r.body.id]);
  return { citaId: c.id, codigo: c.codigo };
}

/** Cita EPS por API, con autorización opcional. */
export async function citaEpsApi(correo: string, turnoId: string, autorizacion?: string): Promise<{ citaId: string; codigo: string }> {
  const tk = await qa.sesionApi(correo);
  const r = await apiQa('POST', '/retenciones', { turnoId }, tk);
  const v = await apiQa('POST', `/retenciones/${r.body.id}/eps`, autorizacion ? { autorizacion } : {}, tk);
  expect(v.body.cobertura).not.toBe('particular');
  if (v.body.monto === 0) await apiQa('POST', `/retenciones/${r.body.id}/confirmar`, {}, tk);
  else await apiQa('POST', `/retenciones/${r.body.id}/pagos`, { token: await tokenTarjeta(TARJETA.aprobada) }, tk);
  const [c] = await sql(`SELECT id, codigo FROM cita WHERE retencion_id = $1`, [r.body.id]);
  return { citaId: c.id, codigo: c.codigo };
}

/** Reemplaza el convenio de una EPS para una especialidad (todas las sedes). */
export async function fijarConvenio(eps: string, especialidad: string, c: { tipo?: 'porcentaje' | 'fijo'; valor: number; autorizacion?: boolean }) {
  await sql(`DELETE FROM convenio_eps WHERE eps_id = (SELECT id FROM eps WHERE nombre = $1) AND especialidad_id = (SELECT id FROM especialidad WHERE nombre = $2)`, [eps, especialidad]);
  await sql(
    `INSERT INTO convenio_eps (id, eps_id, especialidad_id, sede_id, cubierta, tipo, valor, requiere_autorizacion, vigente_desde, creado_en)
     SELECT gen_random_uuid(), e.id, es.id, NULL, true, $3, $4, $5, '2026-01-01', now() FROM eps e, especialidad es WHERE e.nombre = $1 AND es.nombre = $2`,
    [eps, especialidad, c.tipo ?? 'porcentaje', c.valor, !!c.autorizacion],
  );
}
