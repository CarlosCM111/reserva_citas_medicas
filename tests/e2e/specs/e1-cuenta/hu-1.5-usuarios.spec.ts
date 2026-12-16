import { T } from '@medireserva/mensajes';
import { test, expect, qa, sql, correos, enlace, apiQa, iniciarSesion, revisarAxe } from '../../fixtures/entorno';

test.describe('HU-1.5 Usuarios internos, roles y MFA', { tag: ['@HU-1.5', '@inc1'] }, () => {
  test('TC-1.5-01 Dar de alta a un médico y exigir MFA antes del primer acceso', { tag: ['@TC-1.5-01', '@P1', '@E2E'] }, async ({ page, browser }) => {
    // Precondición: el correo del caso no existe (la semilla ya trae al Dr. Núñez; se retira su cuenta)
    await qa.eliminarUsuario('dr.nunez@clinica.com');
    await iniciarSesion(page, 'laura@clinica.com');
    await page.goto('/admin/usuarios');
    await revisarAxe(page);
    await page.getByLabel('Correo').fill('dr.nunez@clinica.com');
    await page.getByLabel('Nombres').fill('Andrés');
    await page.getByLabel('Apellidos').fill('Núñez');
    await page.getByLabel('Rol').selectOption('medico');
    await page.getByRole('checkbox', { name: 'Sede Norte' }).check();
    await page.getByRole('checkbox', { name: 'Sede Sur' }).check();
    await page.getByRole('checkbox', { name: 'Dermatología' }).check();
    await page.getByRole('button', { name: 'Crear usuario' }).click();
    await expect(page.getByText('Invitación enviada')).toBeVisible();

    const ctx = await browser.newContext();
    const med = await ctx.newPage();
    const inv = (await correos('dr.nunez@clinica.com')).find((m) => m.Subject === T.asuntoInvitacion)!;
    await med.goto(enlace(inv.Text, '/invitacion'));
    await med.getByLabel('Define tu contraseña').fill('Nunez2026Seg');
    await med.getByRole('button', { name: 'Guardar contraseña' }).click();
    await expect(med).toHaveURL(/\/login/);
    await med.getByLabel('Correo electrónico').fill('dr.nunez@clinica.com');
    await med.getByLabel('Contraseña').fill('Nunez2026Seg');
    await med.getByRole('button', { name: 'Ingresar' }).click();
    await expect(med).toHaveURL(/\/mfa\/configurar/);
    // Sin MFA no accede a la agenda
    const sinMfa = await med.request.get('/api/agenda/dia');
    expect([401, 403]).toContain(sinMfa.status());
    await med.goto('/agenda');
    await expect(med).toHaveURL(/\/mfa\/configurar/);
    await expect(med.getByTestId('secreto-mfa')).toBeVisible();
    await revisarAxe(med);
    await med.getByLabel('Código de 6 dígitos').fill(await qa.totp('dr.nunez@clinica.com'));
    await med.getByRole('button', { name: 'Activar' }).click();
    await expect(med.getByRole('heading', { name: 'Agenda del día' })).toBeVisible();
    await expect(med.getByRole('link', { name: 'Mi horario' })).toBeVisible();
    await expect(med.getByRole('link', { name: 'Administración' })).toHaveCount(0);
    await ctx.close();
  });

  test('TC-1.5-10 Cerrar de inmediato las sesiones de un usuario desactivado', { tag: ['@TC-1.5-10', '@P1'] }, async ({ page }) => {
    await iniciarSesion(page, 'rec.norte@clinica.com');
    await expect(page.getByRole('heading', { name: 'Agenda del día' })).toBeVisible();
    const laura = await qa.sesionApi('laura@clinica.com');
    const [rec] = await sql(`SELECT id FROM usuario WHERE correo = 'rec.norte@clinica.com'`);
    expect((await apiQa('PUT', `/admin/usuarios/${rec.id}`, { activo: false }, laura)).status).toBe(200);
    const r = page.waitForResponse((x) => x.url().endsWith('/api/yo'));
    await page.goto('/agenda');
    expect((await r).status()).toBe(401);
    await expect(page).toHaveURL(/\/login/);
    await page.getByLabel('Correo electrónico').fill('rec.norte@clinica.com');
    await page.getByLabel('Contraseña').fill('Recep2026Seg');
    await page.getByRole('button', { name: 'Ingresar' }).click();
    await expect(page.locator('.aviso-error')).toHaveText(T.credencialesIncorrectas);
  });
});
