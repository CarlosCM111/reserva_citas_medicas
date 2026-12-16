/**
 * HU-5.1 Resumen de la reserva en pantalla (automatización V7 de TC-5.1-01, 07 y 08).
 */
import type { Page } from '@playwright/test';
import { T } from '@medireserva/mensajes';
import { test, expect, qa, apiQa, iniciarSesion } from '../../fixtures/entorno';
import { buscar, crearTurnos, pagarEnPantalla, TARJETA } from '../../fixtures/reservas';

async function anaRetiene(page: Page) {
  await iniciarSesion(page, 'ana@correo.com');
  await buscar(page);
  await page.getByRole('button', { name: '09:00 Disponible' }).first().click();
  await page.waitForURL(/\/reserva\//);
  return page.url().split('/reserva/')[1].split(/[?#]/)[0];
}

test.describe('HU-5.1 Resumen de la reserva (V7, pantalla)', { tag: ['@HU-5.1', '@inc2'] }, () => {
  test.beforeEach(async () => {
    await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
  });

  test('TC-5.1-01 El resumen muestra los valores del servidor, la cancelación gratuita y el aviso de 3-D Secure', { tag: ['@TC-5.1-01', '@P3'] }, async ({ page }) => {
    await qa.reloj('2026-12-15T10:00:00');
    const id = await anaRetiene(page);
    const api = await apiQa('GET', `/retenciones/${id}`, undefined, await qa.sesionApi('ana@correo.com'));
    await expect(page.getByTestId('resumen')).toHaveText(api.body.resumen);
    await expect(page.getByTestId('resumen')).toContainText('Dr. Andrés Núñez · Dermatología · Sede Norte');
    await expect(page.getByTestId('resumen')).toContainText('18/12/2026, 09:00');
    await expect(page.getByTestId('resumen')).toContainText('85.000 COP');
    await expect(page.getByTestId('cancelacion')).toHaveText('Cancelación gratuita hasta el 17/12/2026 a las 09:00');
    // Reloj del servidor congelado: 600 s restantes (±1 s)
    await expect(page.getByTestId('cuenta-regresiva')).toHaveText(/Tiempo restante: (10:00|09:59)/);
    await expect(page.getByText(T.avisoTresDS(5))).toBeVisible();
  });

  test('TC-5.1-07 Durante 3-D Secure "Cancelar" está deshabilitado con "Estamos procesando tu pago"', { tag: ['@TC-5.1-07', '@P3'] }, async ({ page }) => {
    const id = await anaRetiene(page);
    await pagarEnPantalla(page, TARJETA.tresDS);
    await page.goto(`/reserva/${id}`);
    await expect(page.getByText('Estamos procesando tu pago')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Cancelar', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Volver' })).toBeDisabled();
    const api = await apiQa('GET', `/retenciones/${id}`, undefined, await qa.sesionApi('ana@correo.com'));
    expect(api.body.estado).toBe('activa');
  });

  test('TC-5.1-08 Pasarela no disponible: aviso con la hora de vencimiento y "Pagar" deshabilitado', { tag: ['@TC-5.1-08', '@P3'] }, async ({ page }) => {
    const id = await anaRetiene(page);
    await qa.breaker('pasarela', true);
    await qa.reloj('2026-12-15T10:05:00');
    await page.goto(`/reserva/${id}`);
    await expect(page.getByText('El pago no está disponible por ahora. Tu turno sigue apartado hasta las 10:10')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Pagar' })).toBeDisabled();
    await qa.breaker('pasarela', false);
  });
});
