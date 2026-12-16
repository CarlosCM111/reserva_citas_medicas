import { test, expect, sql, iniciarSesion } from '../../fixtures/entorno';
import { citaPagadaApi, crearTurnos, estadoTurno } from '../../fixtures/reservas';
import type { Page } from '@playwright/test';

/** Desde "Mis citas" pulsa "Reprogramar", elige el turno de las 11:00 del 21/12 y confirma el cambio. */
async function reprogramar(page: Page, codigo: string) {
  await page.goto('/mis-citas');
  await page.locator(`[data-codigo="${codigo}"]`).getByRole('link', { name: 'Reprogramar' }).click();
  await page.waitForURL(/\/buscar\?reprogramar=/);
  await expect(page.getByRole('status').filter({ hasText: 'Elige el nuevo turno' })).toBeVisible();
  await page.getByRole('button', { name: '11:00 Disponible' }).first().click();
  await page.waitForURL(/\/reprogramar\//);
  await page.getByRole('button', { name: 'Confirmar cambio' }).click();
}

test.describe('HU-6.3 Reprogramar mi cita', { tag: ['@HU-6.3', '@inc3'] }, () => {
  test('TC-6.3-01 Reprogramar con intercambio atómico: mismo código, "Reprogramada" y turno anterior libre', { tag: ['@TC-6.3-01', '@TC-6.3-15', '@P1', '@E2E'] }, async ({ page }) => {
    const [original] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const [nuevo] = await crearTurnos('Peña', 'Sede Norte', 'Dermatología', ['2026-12-21T11:00']);
    const c = await citaPagadaApi('ana@correo.com', original);
    await iniciarSesion(page, 'ana@correo.com');
    await reprogramar(page, c.codigo);
    await expect(page.getByRole('heading', { name: 'Cita reprogramada' })).toBeVisible();
    await expect(page.getByTestId('codigo')).toHaveText('MR-2026-000123');
    await expect(page.getByTestId('aviso-correo')).toContainText('a***@correo.com');
    await expect(page.getByRole('status')).toContainText('Nueva fecha: 21/12/2026 a las 11:00 con Dra. Lucía Peña');
    expect(await estadoTurno(original)).toBe('Libre');
    expect(await estadoTurno(nuevo)).toBe('Ocupado');
    await page.goto('/mis-citas');
    const tarjeta = page.locator('[data-codigo="MR-2026-000123"]');
    await expect(tarjeta).toContainText('Reprogramada');
    await expect(tarjeta).toContainText('21/12/2026 11:00');
    const r = await sql(`SELECT count(*)::int n FROM notificacion WHERE cita_id = $1 AND plantilla = 'reprogramacion'`, [c.citaId]);
    expect(r[0].n).toBeGreaterThanOrEqual(1);
  });

  test('TC-6.3-04 Una segunda reprogramación: opción oculta en pantalla y rechazo por API', { tag: ['@TC-6.3-04', '@P1'] }, async ({ page }) => {
    const [original] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    await crearTurnos('Peña', 'Sede Norte', 'Dermatología', ['2026-12-21T11:00']);
    const [otro] = await crearTurnos('Ortiz', 'Sede Norte', 'Dermatología', ['2026-12-22T11:00']);
    const c = await citaPagadaApi('ana@correo.com', original);
    await iniciarSesion(page, 'ana@correo.com');
    await reprogramar(page, c.codigo);
    await expect(page.getByRole('heading', { name: 'Cita reprogramada' })).toBeVisible();
    await page.goto('/mis-citas');
    const tarjeta = page.locator(`[data-codigo="${c.codigo}"]`);
    await expect(tarjeta.getByRole('button', { name: 'Cancelar sin costo' })).toBeVisible();
    await expect(tarjeta.getByRole('link', { name: 'Reprogramar' })).toHaveCount(0);
    const r = await page.request.post(`/api/citas/${c.citaId}/reprogramacion/retener`, { data: { turnoId: otro } });
    expect(r.status()).toBe(409);
    expect((await r.json()).mensaje).toBe('Esta cita ya fue reprogramada. Puedes cancelarla y reservar otra');
  });
});
