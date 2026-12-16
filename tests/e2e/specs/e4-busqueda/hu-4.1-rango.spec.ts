/**
 * Casos nuevos V7 de HU-4.1 (S-04): las fechas son opcionales y la pantalla dice qué rango se aplicó.
 */
import { test, expect } from '../../fixtures/entorno';
import { buscar, crearTurnos } from '../../fixtures/reservas';

test.describe('HU-4.1 Rango de fechas aplicado (V7)', { tag: ['@HU-4.1', '@inc2'] }, () => {
  test('TC-4.1-23 Solo fecha inicial: se completa con PAR-02 = 7 días (17/12 al 23/12)', { tag: ['@TC-4.1-23', '@P2'] }, async ({ page }) => {
    const dias = ['16', '17', '18', '21', '22', '23', '24', '28', '29', '30', '31'];
    await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', dias.map((d) => `2026-12-${d}T09:00`));
    await buscar(page, { desde: '2026-12-17' });
    const res = page.getByRole('region', { name: 'Resultados' });
    await expect(res.getByTestId('rango')).toHaveText('Turnos del 17/12/2026 al 23/12/2026 (sin fecha final se muestran 7 días)');
    const dias2 = res.locator('summary');
    await expect(dias2.first()).toContainText('17/12/2026');
    await expect(dias2.filter({ hasText: '23/12/2026' })).toHaveCount(1);
    await expect(dias2.filter({ hasText: '16/12/2026' })).toHaveCount(0);
    await expect(dias2.filter({ hasText: '24/12/2026' })).toHaveCount(0);
  });

  test('TC-4.1-24 Solo fecha final: se busca desde hoy (15/12 al 18/12)', { tag: ['@TC-4.1-24', '@P2'] }, async ({ page }) => {
    await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-15T11:00', '2026-12-18T09:00', '2026-12-18T10:00', '2026-12-19T09:00']);
    await buscar(page, { hasta: '2026-12-18' });
    const res = page.getByRole('region', { name: 'Resultados' });
    await expect(res.getByTestId('rango')).toHaveText('Turnos del 15/12/2026 al 18/12/2026 (sin fecha inicial se busca desde hoy)');
    await expect(res.getByRole('button', { name: '11:00 Disponible' })).toBeVisible();
    await expect(res.locator('summary').filter({ hasText: '18/12/2026' })).toContainText('2 turnos');
    await expect(res.locator('summary').filter({ hasText: '19/12/2026' })).toHaveCount(0);
  });

  test('TC-4.1-25 Sin fechas: se informa el rango por defecto y la ayuda explica las fechas opcionales', { tag: ['@TC-4.1-25', '@P2'] }, async ({ page }) => {
    await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-16T09:00']);
    await page.goto('/buscar');
    await expect(page.getByText('Las fechas son opcionales')).toContainText('Puedes buscar hasta 31 días a la vez');
    await buscar(page);
    await expect(page.getByRole('region', { name: 'Resultados' }).getByTestId('rango')).toHaveText(
      'Turnos del 15/12/2026 al 21/12/2026 (sin fechas se muestran 7 días desde hoy)',
    );
  });
});
