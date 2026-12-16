import { test, expect, sql, qa, apiQa, iniciarSesion } from '../../fixtures/entorno';
import { citaPagadaApi, crearTurnos } from '../../fixtures/reservas';

test.describe('HU-9.2 Consultar y exportar la auditoría', { tag: ['@HU-9.2', '@inc5'] }, () => {
  test('TC-9.2-01 Consultar el historial completo de una cita y exportarlo', { tag: ['@TC-9.2-01', '@P2', '@E2E'] }, async ({ page }) => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const c = await citaPagadaApi('ana@correo.com', t);
    const ana = await qa.sesionApi('ana@correo.com');
    expect((await apiQa('POST', `/citas/${c.citaId}/cancelar`, {}, ana)).status).toBe(200);
    await iniciarSesion(page, 'laura@clinica.com');
    await page.goto('/admin');
    await page.getByRole('link', { name: 'Auditoría' }).click();
    await page.getByLabel('Código de cita').fill(c.codigo);
    await page.getByRole('button', { name: 'Consultar' }).click();
    const filas = page.locator('tbody tr');
    await expect(filas.filter({ hasText: 'Pago aprobado' })).toHaveCount(1);
    await expect(filas.filter({ hasText: 'Cancelación de cita' })).toContainText('ana@correo.com');
    const textos = await filas.locator('td:nth-child(2)').allTextContents();
    expect(textos.indexOf('Pago aprobado')).toBeLessThan(textos.indexOf('Cancelación de cita'));
    const [descarga] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Exportar CSV' }).click()]);
    expect(descarga.suggestedFilename()).toBe('auditoria.csv');
    expect(await sql(`SELECT 1 FROM auditoria WHERE accion = 'Exportación de auditoría'`)).toHaveLength(1);
  });
});
