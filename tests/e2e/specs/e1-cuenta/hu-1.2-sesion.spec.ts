import { T, msg } from '@medireserva/mensajes';
import { test, expect, qa, sql, iniciarSesion, revisarAxe } from '../../fixtures/entorno';
import type { Page } from '@playwright/test';

async function intentar(page: Page, correo: string, clave: string) {
  await page.getByLabel('Correo electrónico').fill(correo);
  await page.getByLabel('Contraseña').fill(clave);
  const resp = page.waitForResponse((r) => r.url().endsWith('/api/sesion') && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Ingresar' }).click();
  return resp;
}

test.describe('HU-1.2 Inicio y cierre de sesión', { tag: ['@HU-1.2', '@inc1'] }, () => {
  test('TC-1.2-01 Iniciar sesión con credenciales correctas', { tag: ['@TC-1.2-01', '@P1'] }, async ({ page }) => {
    await page.goto('/login');
    await revisarAxe(page);
    const r = await intentar(page, 'ana@correo.com', 'Medi2026Seg');
    expect(r.status()).toBe(200);
    await expect(page).toHaveURL(/\/mis-citas$/);
    await expect(page.getByRole('heading', { name: 'Mis citas' })).toBeVisible();
    const ev = await sql(`SELECT 1 FROM auditoria a JOIN usuario u ON u.id = a.usuario_id WHERE u.correo = 'ana@correo.com' AND a.accion = 'Inicio de sesión' AND a.resultado = 'Éxito'`);
    expect(ev).toHaveLength(1);
    await revisarAxe(page);
  });

  test('TC-1.2-03 Exigir CAPTCHA en el 4.º intento tras 3 fallos', { tag: ['@TC-1.2-03', '@P1'] }, async ({ page }) => {
    await page.goto('/login');
    for (let i = 1; i <= 3; i++) {
      const r = await intentar(page, 'ana@correo.com', 'Errada2026x');
      expect(r.status(), `intento ${i}`).toBe(401);
      await expect(page.getByRole('checkbox', { name: 'No soy un robot' })).toHaveCount(0);
    }
    const cuarto = await intentar(page, 'ana@correo.com', 'Medi2026Seg');
    expect(cuarto.status()).toBe(400);
    await expect(page.locator('.aviso-error')).toHaveText(msg('MSG-03'));
    await revisarAxe(page);
    await page.getByRole('checkbox', { name: 'No soy un robot' }).check();
    const ok = await intentar(page, 'ana@correo.com', 'Medi2026Seg');
    expect(ok.status()).toBe(200);
    await expect(page).toHaveURL(/\/mis-citas$/);
    await expect(page.getByText(/bloquead/i)).toHaveCount(0);
  });

  test('TC-1.2-07 Expirar la sesión del paciente a los 30 min de inactividad', { tag: ['@TC-1.2-07', '@P1', '@reloj'] }, async ({ page }) => {
    await qa.reloj('2026-12-15T10:00:00');
    await iniciarSesion(page, 'ana@correo.com');
    await expect(page).toHaveURL(/\/mis-citas$/);
    await qa.reloj('2026-12-15T10:29:00');
    await page.goto('/mis-citas');
    await expect(page.getByText('Hola Ana')).toBeVisible();
    await qa.reloj('2026-12-15T10:59:00');
    await page.goto('/mis-citas');
    await expect(page).toHaveURL(/\/login\?volver=%2Fmis-citas/);
    await intentar(page, 'ana@correo.com', 'Medi2026Seg');
    await expect(page).toHaveURL(/\/mis-citas$/);
    await expect(page.getByText('Hola Ana')).toBeVisible();
  });

  test('TC-1.2-08 Expirar la sesión del personal interno a los 15 min', { tag: ['@TC-1.2-08', '@P1', '@reloj'] }, async ({ page }) => {
    await qa.reloj('2026-12-15T10:00:00');
    await iniciarSesion(page, 'dr.nunez@clinica.com');
    await expect(page.getByRole('heading', { name: 'Agenda del día' })).toBeVisible();
    await qa.reloj('2026-12-15T10:15:00');
    await page.goto('/agenda');
    await expect(page).toHaveURL(/\/login\?volver=%2Fagenda/);
    await intentar(page, 'dr.nunez@clinica.com', 'Nunez2026Seg');
    await expect(page.getByLabel('Código de tu aplicación de autenticación')).toBeVisible();
    await page.getByLabel('Código de tu aplicación de autenticación').fill(await qa.totp('dr.nunez@clinica.com'));
    await page.getByRole('button', { name: 'Verificar código' }).click();
    await expect(page.getByRole('heading', { name: 'Agenda del día' })).toBeVisible();
  });

  test('TC-1.2-11 Exigir CAPTCHA también para un correo que no existe', { tag: ['@TC-1.2-11', '@P1'] }, async ({ page }) => {
    const cuerpos: string[] = [];
    for (const correo of ['noexiste@correo.com', 'ana@correo.com']) {
      await page.goto('/login');
      for (let i = 0; i < 3; i++) await intentar(page, correo, 'Errada2026x');
      const r = await intentar(page, correo, 'Errada2026x');
      expect(r.status()).toBe(400);
      cuerpos.push(await r.text());
      await expect(page.locator('.aviso-error')).toHaveText(msg('MSG-03'));
      await expect(page.getByRole('checkbox', { name: 'No soy un robot' })).toBeVisible();
    }
    expect(cuerpos[0]).toBe(cuerpos[1]);
    void T;
  });
});
