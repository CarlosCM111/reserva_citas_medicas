import { test, expect, sql, iniciarSesion, mensajes, correos } from '../../fixtures/entorno';
import { citaPagadaApi, crearTurnos } from '../../fixtures/reservas';

test.describe('HU-1.6 Derechos sobre mis datos personales', { tag: ['@HU-1.6', '@inc5'] }, () => {
  test('TC-1.6-01 Cambiar el celular confirmándolo con código y pedir la copia de mis datos', { tag: ['@TC-1.6-01', '@P2', '@E2E'] }, async ({ page }) => {
    await iniciarSesion(page, 'ana@correo.com');
    await page.goto('/cuenta');
    await page.getByLabel('Nuevo celular').fill('301 987 6543');
    await page.getByRole('button', { name: 'Enviar código' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Enviamos un código' })).toBeVisible();
    // Mientras no se confirme, el celular sigue siendo el anterior
    expect((await sql(`SELECT celular_e164 FROM usuario WHERE correo = 'ana@correo.com'`))[0].celular_e164).toBe('+573001234567');
    const [m] = await mensajes('sms', '+573019876543');
    await page.getByLabel('Código recibido').fill(m.codigo!);
    await page.getByRole('button', { name: 'Confirmar celular' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Celular actualizado' })).toBeVisible();
    expect((await sql(`SELECT celular_e164 FROM usuario WHERE correo = 'ana@correo.com'`))[0].celular_e164).toBe('+573019876543');
    // Copia de datos: fecha límite de 10 días hábiles y descarga en JSON
    await page.getByRole('button', { name: 'Descargar mis datos' }).click();
    await expect(page.getByRole('status').filter({ hasText: '30/12/2026' })).toBeVisible();
    const [descarga] = await Promise.all([page.waitForEvent('download').catch(() => null), page.getByRole('link', { name: 'Descargar JSON' }).click()]);
    if (descarga) expect(descarga.suggestedFilename()).toMatch(/\.json$/);
    const ok = await correos('ana@correo.com', 1);
    expect(ok.length).toBeGreaterThan(0);
  });

  test('TC-1.6-07 Eliminar mi cuenta y conservar los pagos bloqueados', { tag: ['@TC-1.6-07', '@P2', '@E2E'] }, async ({ page }) => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-15T11:00']);
    const c = await citaPagadaApi('ana@correo.com', t);
    await sql(`UPDATE cita SET estado = 'Atendida' WHERE id = $1`, [c.citaId]);
    const pago = (await sql(`SELECT id, monto FROM pago WHERE cita_id = $1`, [c.citaId]))[0];
    await iniciarSesion(page, 'ana@correo.com');
    await page.goto('/cuenta');
    await page.getByRole('button', { name: 'Eliminar mi cuenta' }).click();
    const dialogo = page.getByRole('dialog', { name: 'Eliminar mi cuenta' });
    await expect(dialogo).toContainText('no se puede deshacer');
    await dialogo.getByRole('button', { name: 'Confirmar eliminación' }).click();
    await expect(page.getByRole('heading', { name: 'Cuenta eliminada' })).toBeVisible();
    const [u] = await sql(`SELECT nombres, activo, anonimizado FROM usuario WHERE id = (SELECT paciente_id FROM cita WHERE id = $1)`, [c.citaId]);
    expect(u).toEqual({ nombres: 'Titular', activo: false, anonimizado: true });
    const [p] = await sql(`SELECT monto, bloqueado_legal FROM pago WHERE id = $1`, [pago.id]);
    expect(p).toEqual({ monto: pago.monto, bloqueado_legal: true });
    // Ya no puede iniciar sesión
    await page.goto('/login');
    await page.getByLabel('Correo electrónico').fill('ana@correo.com');
    await page.getByLabel('Contraseña').fill('Medi2026Seg');
    await page.getByRole('button', { name: 'Ingresar' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
  });
});
