/**
 * HU-3.5 Agenda del día en pantalla (automatización V7 de TC-3.5-02 y TC-3.5-03).
 */
import { test, expect, qa, apiQa, iniciarSesion } from '../../fixtures/entorno';
import { citaPagadaApi, crearTurnos } from '../../fixtures/reservas';

test.describe('HU-3.5 Agenda del día (V7, pantalla)', { tag: ['@HU-3.5', '@inc3'] }, () => {
  test.beforeEach(async () => {
    // Citas de hoy (16/12) con tres médicos de Sede Norte, pagadas con tarjeta el día anterior
    const [a] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-16T09:00']);
    const [b] = await crearTurnos('Ortiz', 'Sede Norte', 'Dermatología', ['2026-12-16T10:00']);
    const [c] = await crearTurnos('Peña', 'Sede Norte', 'Dermatología', ['2026-12-16T11:00']);
    await citaPagadaApi('ana@correo.com', a);
    await citaPagadaApi('luis@correo.com', b);
    await citaPagadaApi('marta@correo.com', c);
    await qa.reloj('2026-12-16T07:00:00');
  });

  test('TC-3.5-02 La agenda no expone datos de tarjeta ni en pantalla ni en la API', { tag: ['@TC-3.5-02', '@P3', '@seguridad'] }, async ({ page }) => {
    await iniciarSesion(page, 'rec.norte@clinica.com');
    // Se lee el cuerpo apenas llega: WebKit lo descarta si la página navega antes de leerlo
    let cuerpo = '';
    page.on('response', async (r) => {
      if (r.url().includes('/agenda-dia')) cuerpo = (await r.text().catch(() => '')) || cuerpo;
    });
    await page.goto('/agenda');
    await expect(page.getByRole('table')).toBeVisible();
    await expect.poll(() => cuerpo).not.toBe('');
    await expect(page.getByRole('row')).toHaveCount(4);
    const pantalla = await page.locator('main').innerText();
    for (const t of [cuerpo, pantalla]) {
      expect(t).not.toMatch(/4111111111111111|411111|•••• ?1111|\b1111\b/);
      expect(t).not.toMatch(/"(token|ultimos4|bin|pan|franquicia|tarjeta)"/i);
    }
    const api = await apiQa('GET', '/agenda-dia', undefined, await qa.sesionApi('rec.norte@clinica.com'));
    expect(JSON.stringify(api.body)).not.toMatch(/ultimos4|token|4111|1111/);
  });

  test('TC-3.5-03 La recepción filtra la agenda de su sede por médico', { tag: ['@TC-3.5-03', '@P3'] }, async ({ page }) => {
    await iniciarSesion(page, 'rec.norte@clinica.com');
    await page.goto('/agenda');
    await expect(page.getByRole('row')).toHaveCount(4);
    await page.getByLabel('Médico').selectOption({ label: 'Dr. Andrés Núñez' });
    await expect(page.getByRole('row')).toHaveCount(2);
    const fila = page.getByRole('row').nth(1);
    await expect(fila).toContainText('09:00');
    await expect(fila).toContainText('Dr. Andrés Núñez');
    await page.getByLabel('Médico').selectOption({ label: 'Todos' });
    await expect(page.getByRole('row')).toHaveCount(4);
  });
});
