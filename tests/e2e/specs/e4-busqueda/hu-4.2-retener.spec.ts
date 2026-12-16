import { T } from '@medireserva/mensajes';
import { test, expect, sql, qa, iniciarSesion, apiQa } from '../../fixtures/entorno';
import { buscar, crearTurnos, estadoTurno, pagarEnPantalla, pasarela, TARJETA } from '../../fixtures/reservas';
import type { Page } from '@playwright/test';

/** Abre el día 18/12 en el buscador y selecciona la hora indicada. */
async function elegir(page: Page, hora: string, dia = '18/12/2026') {
  await buscar(page);
  const entrada = page.getByRole('region', { name: 'Resultados' });
  const resumen = entrada.locator('summary', { hasText: dia }).first();
  if (!(await resumen.locator('xpath=..').getAttribute('open').then((x) => x !== null))) await resumen.click();
  await entrada.getByRole('list', { name: new RegExp(dia.replace(/\//g, '\\/')) }).getByRole('button', { name: `${hora} Disponible` }).first().click();
  await page.waitForURL(/\/reserva\//);
}

test.describe('HU-4.2 Retener el turno mientras se paga', { tag: ['@HU-4.2', '@inc2'] }, () => {
  test.beforeEach(async () => {
    await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00', '2026-12-18T10:00', '2026-12-30T09:00']);
  });

  test('TC-4.2-01 Retener el turno: cuenta regresiva de 10:00 y deja de verse para otros en ≤ 5 s', { tag: ['@TC-4.2-01', '@P1'] }, async ({ page, browser }) => {
    await iniciarSesion(page, 'ana@correo.com');
    await elegir(page, '09:00');
    await expect(page.getByRole('timer')).toHaveText(/Tiempo restante: (10:00|09:5\d)/);
    const t0 = Date.now();
    const ctx = await browser.newContext();
    const otro = await ctx.newPage();
    await buscar(otro);
    await expect(otro.getByRole('button', { name: '10:00 Disponible' })).toBeVisible();
    await expect(otro.getByRole('button', { name: '09:00 Disponible' })).toHaveCount(0);
    expect(Date.now() - t0).toBeLessThanOrEqual(5000);
    await ctx.close();
  });

  test('TC-4.2-04 Una nueva retención libera la anterior', { tag: ['@TC-4.2-04', '@P1'] }, async ({ page, context }) => {
    await iniciarSesion(page, 'ana@correo.com');
    await elegir(page, '09:00');
    const b = await context.newPage();
    await elegir(b, '10:00');
    const [t9] = await sql(`SELECT id FROM turno WHERE inicio = '2026-12-18 09:00-05'`);
    expect(await estadoTurno(t9.id)).toBe('Libre');
    expect((await sql(`SELECT count(*)::int n FROM retencion WHERE estado = 'activa'`))[0].n).toBe(1);
  });

  test('TC-4.2-06 Con un pago Pendiente en otra pestaña no se puede retener otro turno', { tag: ['@TC-4.2-06', '@P1'] }, async ({ page, context }) => {
    await iniciarSesion(page, 'ana@correo.com');
    await elegir(page, '09:00');
    await pasarela.control({ pendiente: true });
    await pagarEnPantalla(page, TARJETA.aprobada);
    await expect(page.getByText(T.procesandoPago)).toBeVisible();
    const b = await context.newPage();
    await buscar(b);
    await b.getByRole('button', { name: '10:00 Disponible' }).click();
    await expect(b.locator('.aviso[role=alert]')).toContainText('Tienes un pago en curso. Espera su resultado');
    expect((await sql(`SELECT estado FROM retencion`))[0].estado).toBe('activa');
  });

  test('TC-4.2-20 Una búsqueda nueva quita el aviso del turno que no se pudo apartar (REG-4.2-01)', { tag: ['@TC-4.2-20', '@REG-4.2-01', '@P1'] }, async ({ page, context }) => {
    await crearTurnos('Núñez', 'Sede Norte', 'Medicina general', ['2026-12-18T15:00']);
    await iniciarSesion(page, 'ana@correo.com');
    await elegir(page, '09:00');
    await pasarela.control({ pendiente: true });
    await pagarEnPantalla(page, TARJETA.aprobada);
    await expect(page.getByText(T.procesandoPago)).toBeVisible();
    const b = await context.newPage();
    await buscar(b);
    await b.getByRole('button', { name: '10:00 Disponible' }).click();
    await expect(b.locator('.aviso[role=alert]')).toContainText('Tienes un pago en curso');
    await buscar(b, { especialidad: 'Medicina general' });
    await expect(b.getByRole('region', { name: 'Resultados' })).toContainText('Núñez');
    await expect(b.locator('.aviso[role=alert]')).toHaveCount(0);
  });

  test('TC-4.2-07 Con un pago En autenticación en otra pestaña no se puede retener otro turno', { tag: ['@TC-4.2-07', '@P1'] }, async ({ page, context }) => {
    await iniciarSesion(page, 'ana@correo.com');
    await elegir(page, '09:00');
    await pagarEnPantalla(page, TARJETA.tresDS);
    await expect(page.getByRole('heading', { name: 'Banco de pruebas' })).toBeVisible();
    const b = await context.newPage();
    await buscar(b);
    await b.getByRole('button', { name: '10:00 Disponible' }).click();
    await expect(b.locator('.aviso[role=alert]')).toContainText('Tienes un pago en curso. Espera su resultado');
    expect((await sql(`SELECT estado FROM retencion`))[0].estado).toBe('activa');
  });

  test('TC-4.2-13 El visitante elige el turno, inicia sesión y queda retenido a su nombre', { tag: ['@TC-4.2-13', '@P1'] }, async ({ page }) => {
    await buscar(page);
    await page.getByRole('button', { name: '09:00 Disponible' }).click();
    await page.waitForURL(/\/login/);
    await page.getByLabel('Correo electrónico').fill('ana@correo.com');
    await page.getByLabel('Contraseña').fill('Medi2026Seg');
    await page.getByRole('button', { name: 'Ingresar' }).click();
    await page.waitForURL(/\/reserva\//);
    await expect(page.getByTestId('resumen')).toContainText('Dr. Andrés Núñez');
    const [r] = await sql(`SELECT u.correo FROM retencion r JOIN usuario u ON u.id = r.paciente_id`);
    expect(r.correo).toBe('ana@correo.com');
  });

  test('TC-4.2-16 Pagar una retención reemplazada no llega a la pasarela', { tag: ['@TC-4.2-16', '@P1'] }, async ({ page, context }) => {
    await iniciarSesion(page, 'ana@correo.com');
    await elegir(page, '09:00');
    const b = await context.newPage();
    await elegir(b, '10:00');
    await pagarEnPantalla(page, TARJETA.aprobada);
    await expect(page.locator('.aviso[role=alert]').filter({ hasText: 'Esta reserva ya no está activa' })).toContainText('Esta reserva ya no está activa. Continúa con tu turno de las 10:00');
    expect((await pasarela.estado()).creadas).toBe(0);
  });

  test('TC-4.2-17 "Volver" libera el turno de inmediato', { tag: ['@TC-4.2-17', '@P2'] }, async ({ page }) => {
    await iniciarSesion(page, 'ana@correo.com');
    await elegir(page, '09:00');
    await page.getByRole('button', { name: 'Volver' }).click();
    await page.waitForURL(/\/buscar/);
    const [t9] = await sql(`SELECT id FROM turno WHERE inicio = '2026-12-18 09:00-05'`);
    expect(await estadoTurno(t9.id)).toBe('Libre');
  });

  test('TC-4.2-18 Con un pago Pendiente no se puede volver ni cancelar', { tag: ['@TC-4.2-18', '@P1'] }, async ({ page }) => {
    await iniciarSesion(page, 'ana@correo.com');
    await elegir(page, '09:00');
    await pasarela.control({ pendiente: true });
    await pagarEnPantalla(page, TARJETA.aprobada);
    await expect(page.getByText(T.procesandoPago)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Volver' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Cancelar' })).toBeDisabled();
    const id = page.url().split('/reserva/')[1].split('?')[0];
    const tk = await qa.sesionApi('ana@correo.com');
    expect((await apiQa('DELETE', `/retenciones/${id}`, undefined, tk)).status).toBe(409);
    expect((await sql(`SELECT estado FROM retencion WHERE id = $1`, [id]))[0].estado).toBe('activa');
  });

  test('TC-4.2-19 Reloj del dispositivo adelantado 2 h: la cuenta y la fecha vienen del servidor', { tag: ['@TC-4.2-19', '@P2'] }, async ({ page }) => {
    await page.clock.install({ time: new Date(Date.now() + 2 * 3600_000) });
    await iniciarSesion(page, 'ana@correo.com');
    await buscar(page, { desde: '2026-12-30', hasta: '2026-12-30' });
    await page.getByRole('button', { name: '09:00 Disponible' }).click();
    await page.waitForURL(/\/reserva\//);
    await expect(page.getByRole('timer')).toHaveText(/Tiempo restante: (10:00|09:5\d)/);
    await expect(page.getByTestId('cancelacion')).toHaveText('Cancelación gratuita hasta el 29/12/2026 a las 09:00');
  });
});
