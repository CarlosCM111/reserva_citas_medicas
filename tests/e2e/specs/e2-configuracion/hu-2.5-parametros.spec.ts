import { T } from '@medireserva/mensajes';
import { test, expect, qa, sql, correos, enlace, apiQa, iniciarSesion, revisarAxe } from '../../fixtures/entorno';

test.describe('HU-2.5 Parámetros del sistema', { tag: ['@HU-2.5', '@inc1'] }, () => {
  test('TC-2.5-09 Rechazar el guardado sobre una versión vieja', { tag: ['@TC-2.5-09', '@P1'] }, async ({ page, context }) => {
    await iniciarSesion(page, 'laura@clinica.com');
    await page.goto('/admin/parametros');
    const b = await context.newPage();
    await b.goto('/admin/parametros');
    await expect(page.getByTestId('version-parametros')).toHaveText('12');
    await expect(b.getByTestId('version-parametros')).toHaveText('12');
    await revisarAxe(page);
    await page.getByLabel(/^PAR-15 ·/).fill('48');
    await page.getByRole('button', { name: 'Guardar parámetros' }).click();
    await expect(page.getByRole('status')).toHaveText(T.parametrosGuardados);
    await expect(page.getByTestId('version-parametros')).toHaveText('13');
    await b.getByLabel(/^PAR-10 ·/).fill('48');
    await b.getByRole('button', { name: 'Guardar parámetros' }).click();
    await expect(b.locator('.aviso-error')).toHaveText(T.parametrosCambiaron);
    expect((await sql(`SELECT valores->>'PAR-10' v FROM parametro_conjunto ORDER BY version DESC LIMIT 1`))[0].v).toBe('24');
  });

  test('TC-2.5-17 Conservar la vigencia de un enlace de recuperación ya emitido al cambiar PAR-24', { tag: ['@TC-2.5-17', '@P1', '@reloj'] }, async ({ page }) => {
    await qa.reloj('2026-12-15T10:00:00');
    await apiQa('POST', '/recuperacion', { correo: 'ana@correo.com' });
    const eAna = enlace((await correos('ana@correo.com'))[0].Text, '/restablecer');
    await qa.reloj('2026-12-15T10:01:00');
    const laura = await qa.sesionApi('laura@clinica.com');
    const g = await apiQa('PUT', '/parametros', { version: 12, cambios: { 'PAR-24': 10 } }, laura);
    expect(g.body.mensaje).toBe(T.parametrosGuardados);
    await qa.reloj('2026-12-15T10:02:00');
    await apiQa('POST', '/recuperacion', { correo: 'luis@correo.com' });
    const eLuis = enlace((await correos('luis@correo.com'))[0].Text, '/restablecer');
    await qa.reloj('2026-12-15T10:12:00');
    await page.goto(eLuis);
    await expect(page.getByText(T.enlaceInvalido)).toBeVisible();
    await qa.reloj('2026-12-15T10:29:59');
    await page.goto(eAna);
    await expect(page.getByLabel('Nueva contraseña')).toBeVisible();
  });
});
