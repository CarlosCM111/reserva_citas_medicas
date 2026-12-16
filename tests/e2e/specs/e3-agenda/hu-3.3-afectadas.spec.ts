import { test, expect, sql, qa, apiQa, iniciarSesion } from '../../fixtures/entorno';
import { citaEpsApi, citaPagadaApi, crearTurnos, fijarConvenio, simEps } from '../../fixtures/reservas';
import type { Page } from '@playwright/test';

const estado = async (id: string) => (await sql(`SELECT estado FROM cita WHERE id = $1`, [id]))[0].estado as string;

/** El médico llena el bloqueo del día en su pantalla y pulsa "Guardar bloqueo". */
async function pedirBloqueo(page: Page, fecha: string) {
  await page.goto('/agenda/bloqueos');
  await page.getByLabel('Desde').fill(`${fecha}T00:00`);
  await page.getByLabel('Hasta').fill(`${fecha}T23:59`);
  await page.getByLabel('Motivo (interno, no lo ven los pacientes)').fill('Incapacidad');
  await page.getByRole('button', { name: 'Guardar bloqueo' }).click();
  return page.getByRole('dialog', { name: 'Confirmar bloqueo' });
}

/** Bloqueo confirmado por API como el Dr. Núñez. */
async function bloquearApi(fecha: string) {
  const tk = await qa.sesionApi('dr.nunez@clinica.com');
  const r = await apiQa('POST', '/bloqueos', { fecha, motivo: 'Incapacidad', confirmar: true }, tk);
  expect(r.status).toBe(200);
}

test.describe('HU-3.3 Citas afectadas por la clínica', { tag: ['@HU-3.3', '@inc4'] }, () => {
  test('TC-3.3-01 Ver el impacto, cancelar el diálogo y luego confirmar el bloqueo', { tag: ['@TC-3.3-01', '@P1', '@E2E'] }, async ({ page }) => {
    const turnos = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-23T09:00', '2026-12-23T09:20', '2026-12-23T09:40']);
    const citas = [];
    for (const [i, correo] of ['ana@correo.com', 'luis@correo.com', 'marta@correo.com'].entries()) citas.push(await citaPagadaApi(correo, turnos[i]));
    await iniciarSesion(page, 'dr.nunez@clinica.com');
    let dialogo = await pedirBloqueo(page, '2026-12-23');
    await expect(dialogo).toContainText('Este bloqueo afecta 3 citas confirmadas. Los pacientes serán notificados');
    await dialogo.getByRole('button', { name: 'No bloquear' }).click();
    await expect(dialogo).toHaveCount(0);
    expect(await estado(citas[0].citaId)).toBe('Confirmada');
    expect(await sql(`SELECT 1 FROM bloqueo`)).toHaveLength(0);
    dialogo = await pedirBloqueo(page, '2026-12-23');
    await dialogo.getByRole('button', { name: 'Confirmar bloqueo' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Bloqueo guardado' })).toBeVisible();
    for (const c of citas) expect(await estado(c.citaId)).toBe('Reprogramación requerida');
    expect((await sql(`SELECT count(*)::int n FROM alerta WHERE tipo = 'llamar_paciente'`))[0].n).toBe(3);
    // Ana ve la cita afectada con su plazo y las dos opciones
    await iniciarSesion(page, 'ana@correo.com');
    await page.goto('/mis-citas');
    const tarjeta = page.locator(`[data-codigo="${citas[0].codigo}"]`);
    await expect(tarjeta).toContainText('Plazo: 18/12/2026 10:00');
    await expect(tarjeta.getByRole('link', { name: 'Elegir nuevo turno' })).toBeVisible();
    await expect(tarjeta.getByRole('button', { name: 'Cancelar y recibir mi dinero' })).toBeVisible();
  });

  test('TC-3.3-02 Elegir un nuevo turno en otra sede sin consumir la reprogramación', { tag: ['@TC-3.3-02', '@P1', '@E2E'] }, async ({ page }) => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-23T09:00']);
    const c = await citaPagadaApi('ana@correo.com', t);
    await bloquearApi('2026-12-23');
    const [nuevo] = await crearTurnos('Peña', 'Sede Sur', 'Dermatología', ['2026-12-26T10:00']);
    await iniciarSesion(page, 'ana@correo.com');
    await page.goto('/mis-citas');
    await page.locator(`[data-codigo="${c.codigo}"]`).getByRole('link', { name: 'Elegir nuevo turno' }).click();
    await page.waitForURL(/\/buscar\?reprogramar=/);
    await expect(page.getByRole('status').filter({ hasText: 'misma especialidad, cualquier sede' })).toBeVisible();
    // El turno del 26/12 queda fuera de la primera semana: el buscador ofrece ir al próximo disponible
    await page.getByRole('button', { name: 'Ir a esa fecha' }).click();
    await page.getByRole('button', { name: '10:00 Disponible' }).first().click();
    await page.waitForURL(/\/reprogramar\//);
    await page.getByRole('button', { name: 'Confirmar cambio' }).click();
    await expect(page.getByRole('heading', { name: 'Nuevo turno confirmado' })).toBeVisible();
    await expect(page.getByTestId('codigo')).toHaveText(c.codigo);
    const [f] = await sql(`SELECT estado, reprogramaciones, monto, turno_id FROM cita WHERE id = $1`, [c.citaId]);
    expect(f).toEqual({ estado: 'Confirmada', reprogramaciones: 0, monto: 85000, turno_id: nuevo });
    expect(await sql(`SELECT 1 FROM reembolso`)).toHaveLength(0);
  });

  test('TC-3.3-06 Cancelar una cita EPS afectada: reembolso del copago y anulación informada a la EPS al 2.º intento', { tag: ['@TC-3.3-06', '@P2'] }, async ({ page }) => {
    await fijarConvenio('EPS Andina', 'Dermatología', { valor: 17.5, autorizacion: true });
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-23T09:00']);
    const c = await citaEpsApi('ana@correo.com', t, 'AUT-2026-778899');
    await bloquearApi('2026-12-23');
    await simEps.control({ modo: 'timeout' });
    await iniciarSesion(page, 'ana@correo.com');
    await page.goto('/mis-citas');
    const tarjeta = page.locator(`[data-codigo="${c.codigo}"]`);
    await tarjeta.getByRole('button', { name: 'Cancelar y recibir mi dinero' }).click();
    const dialogo = tarjeta.getByRole('dialog', { name: 'Cancelar cita' });
    await expect(dialogo.getByTestId('cotizacion')).toHaveText('Te devolveremos 14.875 COP');
    await dialogo.getByRole('button', { name: 'Confirmar cancelación' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Tu cita fue cancelada' })).toBeVisible();
    expect(await estado(c.citaId)).toBe('Cancelada por la clínica');
    expect((await sql(`SELECT monto FROM reembolso`))[0].monto).toBe(14875);
    await qa.procesar();
    await simEps.control({ modo: 'activa' });
    await qa.reloj('2026-12-15T10:05:00');
    await expect.poll(async () => (await sql(`SELECT estado FROM anulacion_eps`))[0]?.estado, { timeout: 15_000 }).toBe('anulada');
    expect((await simEps.estado()).anulaciones.filter((a: any) => a.numero === 'AUT-2026-778899').length).toBeGreaterThanOrEqual(1);
  });

  test('TC-3.3-10 Avisar antes de confirmar un bloqueo con cancelación inmediata y alertar a recepción', { tag: ['@TC-3.3-10', '@P1', '@E2E'] }, async ({ page }) => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-16T09:00']);
    const c = await citaPagadaApi('ana@correo.com', t);
    await qa.reloj('2026-12-16T08:00:00');
    await iniciarSesion(page, 'dr.nunez@clinica.com');
    const dialogo = await pedirBloqueo(page, '2026-12-16');
    await expect(dialogo).toContainText('1 cita empieza en menos de 3 horas y se cancelará de inmediato con devolución total');
    await dialogo.getByRole('button', { name: 'Confirmar bloqueo' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Bloqueo guardado' })).toBeVisible();
    expect(await estado(c.citaId)).toBe('Cancelada por la clínica');
    expect((await sql(`SELECT monto FROM reembolso`))[0].monto).toBe(85000);
    const tk = await qa.sesionApi('rec.norte@clinica.com');
    const r = await apiQa('GET', '/alertas?tipo=llamar_paciente', undefined, tk);
    expect(r.body.alertas.map((a: any) => a.texto)).toContain('Llamar a Ana: cita 16/12/2026 09:00 cancelada por la clínica');
  });
});

test.describe('HU-2.4 Cierre de sede con citas', { tag: ['@HU-2.4', '@inc4'] }, () => {
  test('TC-2.4-04 Pedir confirmación y derivar a HU-3.3 un cierre con 8 citas', { tag: ['@TC-2.4-04', '@P1', '@E2E'] }, async ({ page }) => {
    const inicios = ['14:00', '14:20', '14:40', '15:00', '15:20', '15:40', '16:00', '16:20'].map((h) => `2026-12-18T${h}`);
    const turnos = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', inicios);
    const [mg] = await sql(`SELECT id FROM especialidad WHERE nombre = 'Medicina general'`);
    await sql(
      `INSERT INTO medico_especialidad_sede SELECT m.id, $1, s.id FROM medico m, sede s WHERE m.nombre ILIKE '%Núñez%' AND s.nombre = 'Sede Norte' ON CONFLICT DO NOTHING`,
      [mg.id],
    );
    await sql(`UPDATE turno SET especialidad_id = $1 WHERE id = ANY($2::uuid[])`, [mg.id, turnos.slice(4)]);
    const pacientes = ['ana@correo.com', 'luis@correo.com', 'marta@correo.com', 'rosa@correo.com'];
    const citas: string[] = [];
    for (let i = 0; i < 8; i++) citas.push((await citaPagadaApi(pacientes[i % 4], turnos[i])).citaId);
    await iniciarSesion(page, 'adm.norte@clinica.com');
    await page.goto('/admin/calendario');
    await page.locator('#c-sede').selectOption({ label: 'Sede Norte' });
    await page.locator('#c-inicio').fill('2026-12-18T14:00');
    await page.locator('#c-fin').fill('2026-12-18T18:00');
    await page.getByRole('button', { name: 'Guardar cierre' }).click();
    const dialogo = page.getByRole('dialog', { name: 'Confirmar cambio de calendario' });
    await expect(dialogo).toContainText('Este cierre afecta 8 citas confirmadas');
    expect(await sql(`SELECT 1 FROM cierre_sede`)).toHaveLength(0);
    await dialogo.getByRole('button', { name: 'Confirmar y notificar' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Cierre guardado' })).toBeVisible();
    for (const id of citas) expect(await estado(id)).toBe('Reprogramación requerida');
    await expect
      .poll(async () => (await sql(`SELECT count(DISTINCT cita_id)::int n FROM notificacion WHERE plantilla = 'cita_afectada'`))[0].n)
      .toBe(8);
  });
});
