import { T } from '@medireserva/mensajes';
import type { Page } from '@playwright/test';
import { test, expect, sql, iniciarSesion, correos } from '../../fixtures/entorno';
import { buscar, crearTurnos, fijarConvenio, pagarEnPantalla, simEps, TARJETA, ultimaTx } from '../../fixtures/reservas';

/** Ana retiene el 18/12/2026 09:00 de Dermatología desde el buscador. */
async function anaRetiene(page: Page) {
  await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00', '2026-12-18T09:20']);
  await iniciarSesion(page, 'ana@correo.com');
  await buscar(page);
  await page.getByRole('button', { name: '09:00 Disponible' }).first().click();
  await page.waitForURL(/\/reserva\//);
  await expect(page.getByRole('radio', { name: 'Usar mi EPS' })).toBeEnabled();
}

test.describe('HU-5.3 Validar cobertura EPS y calcular copago', { tag: ['@HU-5.3', '@inc3'] }, () => {
  test('TC-5.3-01 Valida con el documento enmascarado de la cuenta y muestra el copago', { tag: ['@TC-5.3-01', '@P1', '@E2E'] }, async ({ page }) => {
    await anaRetiene(page);
    await expect(page.getByRole('radio', { name: 'Pago particular' })).toBeChecked();
    await page.getByRole('radio', { name: 'Usar mi EPS' }).check();
    const eps = page.getByRole('region', { name: 'Cobertura EPS' });
    await expect(eps).toContainText('Validaremos tu afiliación con CC ******4050');
    await expect(eps.getByRole('textbox')).toHaveCount(0);
    await expect(page.getByTestId('copago')).toHaveText('Copago: 14.875 COP');
    await expect(page.getByRole('button', { name: 'Pagar copago' })).toBeVisible();
    expect((await simEps.estado()).consultas.at(-1).documento).toBe('1020304050');
  });

  test('TC-5.3-05 Timeout de la EPS: "Reintentar" una sola vez y luego solo pago particular', { tag: ['@TC-5.3-05', '@P1'] }, async ({ page }) => {
    test.setTimeout(90_000);
    await simEps.control({ modo: 'timeout' });
    await anaRetiene(page);
    await page.getByRole('radio', { name: 'Usar mi EPS' }).check();
    const alerta = page.getByRole('region', { name: 'Cobertura EPS' }).getByRole('alert');
    await expect(alerta).toContainText(T.epsSinRespuestaReintentar, { timeout: 20_000 });
    await expect(alerta.getByRole('button', { name: 'Pagar como particular: 85.000 COP' })).toBeVisible();
    await alerta.getByRole('button', { name: 'Reintentar' }).click();
    await expect(alerta).toContainText('Tu EPS no responde en este momento', { timeout: 20_000 });
    await expect(alerta.getByRole('button', { name: 'Reintentar' })).toHaveCount(0);
    await alerta.getByRole('button', { name: 'Pagar como particular: 85.000 COP' }).click();
    await expect(page.getByRole('radio', { name: 'Pago particular' })).toBeChecked();
    await expect(page.getByRole('button', { name: 'Pagar', exact: true })).toBeVisible();
    await expect(page.getByRole('timer')).toContainText(/Tiempo restante: 0\d:\d\d|Tiempo restante: 10:00/);
  });

  test('TC-5.3-07 Autorización vigente: copago calculado y "Pagar copago"', { tag: ['@TC-5.3-07', '@P1'] }, async ({ page }) => {
    await fijarConvenio('EPS Andina', 'Dermatología', { valor: 17.5, autorizacion: true });
    await anaRetiene(page);
    await page.getByRole('radio', { name: 'Usar mi EPS' }).check();
    await page.getByLabel('Número de autorización').fill('AUT-2026-778899');
    await page.getByRole('button', { name: 'Validar autorización' }).click();
    await expect(page.getByTestId('copago')).toHaveText('Copago: 14.875 COP');
    await expect(page.getByRole('button', { name: 'Pagar copago' })).toBeVisible();
  });
});

test.describe('HU-2.3 Convenios EPS', { tag: ['@HU-2.3', '@inc3'] }, () => {
  test('TC-2.3-06 El mismo copago en resumen, pasarela y comprobante', { tag: ['@TC-2.3-06', '@P2', '@E2E', '@fase3-extra'] }, async ({ page }) => {
    await anaRetiene(page);
    await page.getByRole('radio', { name: 'Usar mi EPS' }).check();
    await expect(page.getByTestId('copago')).toHaveText('Copago: 14.875 COP');
    await expect(page.getByTestId('resumen')).toContainText('14.875 COP');
    await pagarEnPantalla(page, TARJETA.aprobada);
    await expect(page.getByRole('heading', { name: 'Cita confirmada' })).toBeVisible();
    expect((await ultimaTx()).monto).toBe(14875);
    const [c] = await sql(`SELECT id, monto, cobertura FROM cita`);
    expect(c).toMatchObject({ monto: 14875, cobertura: 'EPS Andina' });
    const correo = (await correos('ana@correo.com')).find((x) => x.Subject === T.asuntoComprobante)!;
    expect(correo.Text).toContain('Valor pagado: 14.875 COP');
    const pdf = await page.request.get(`/api/citas/${c.id}/comprobante`);
    expect(pdf.ok()).toBe(true);
    expect((await pdf.body()).subarray(0, 4).toString()).toBe('%PDF');
  });
});
