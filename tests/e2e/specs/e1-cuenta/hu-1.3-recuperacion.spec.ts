import { T } from '@medireserva/mensajes';
import { test, expect, qa, sql, correos, enlace, apiQa, iniciarSesion, revisarAxe } from '../../fixtures/entorno';

test.describe('HU-1.3 Recuperación de contraseña y reinicio de MFA', { tag: ['@HU-1.3', '@inc1'] }, () => {
  test('TC-1.3-02 Restablecer la contraseña y cerrar todas las sesiones', { tag: ['@TC-1.3-02', '@P2', '@E2E', '@fase3-extra'] }, async ({ page, browser }) => {
    const nav1 = await browser.newContext();
    const nav2 = await browser.newContext();
    const s1 = await nav1.newPage();
    const s2 = await nav2.newPage();
    await iniciarSesion(s1, 'ana@correo.com');
    await iniciarSesion(s2, 'ana@correo.com');
    await expect(s1).toHaveURL(/mis-citas/);
    await expect(s2).toHaveURL(/mis-citas/);

    await page.goto('/recuperar');
    await revisarAxe(page);
    await page.getByLabel('Correo electrónico').fill('ana@correo.com');
    await page.getByRole('button', { name: 'Enviar enlace' }).click();
    await expect(page.getByText(T.recuperacionNeutra)).toBeVisible();
    const url = enlace((await correos('ana@correo.com')).find((m) => m.Subject === T.asuntoRecuperacion)!.Text, '/restablecer');
    await page.goto(url);
    await page.getByLabel('Nueva contraseña').fill('Nueva2026Seg');
    await page.getByRole('button', { name: 'Guardar contraseña' }).click();
    await expect(page.getByRole('status')).toBeVisible();
    expect((await apiQa('POST', '/sesion', { correo: 'ana@correo.com', clave: 'Nueva2026Seg' }, undefined, '181.70.9.9')).status).toBe(200);

    for (const s of [s1, s2]) {
      await s.reload();
      await expect(s).toHaveURL(/\/login/);
    }
    await page.goto(url);
    await expect(page.getByText(T.enlaceInvalido)).toBeVisible();
    await nav1.close();
    await nav2.close();
  });

  test('TC-1.3-03 Rechazar el enlace en el borde de 30 min', { tag: ['@TC-1.3-03', '@P2', '@reloj'] }, async ({ page }) => {
    await qa.reloj('2026-12-15T09:00:00');
    await apiQa('POST', '/recuperacion', { correo: 'ana@correo.com' });
    await apiQa('POST', '/recuperacion', { correo: 'luis@correo.com' });
    const eAna = enlace((await correos('ana@correo.com'))[0].Text, '/restablecer');
    const eLuis = enlace((await correos('luis@correo.com'))[0].Text, '/restablecer');
    await qa.reloj('2026-12-15T09:29:59');
    await page.goto(eAna);
    await expect(page.getByLabel('Nueva contraseña')).toBeVisible();
    await qa.reloj('2026-12-15T09:31:00');
    await page.goto(eLuis);
    await expect(page.getByText(T.enlaceInvalido)).toBeVisible();
    await expect(page.getByLabel('Nueva contraseña')).toHaveCount(0);
  });

  test('TC-1.3-06 Reiniciar la MFA con videollamada y segundo aprobador', { tag: ['@TC-1.3-06', '@P2', '@E2E', '@fase3-extra', '@reloj'] }, async ({ page, browser }) => {
    await qa.reloj('2026-12-15T10:00:00');
    const t1 = await qa.sesionApi('dr.nunez@clinica.com', undefined, '181.70.1.1');
    const t2 = await qa.sesionApi('dr.nunez@clinica.com', undefined, '181.70.1.2');
    await iniciarSesion(page, 'laura@clinica.com');
    await page.goto('/admin/mfa');
    await revisarAxe(page);
    await page.getByLabel('Usuario').selectOption({ label: 'dr.nunez@clinica.com' });
    await page.getByRole('checkbox', { name: 'Verifiqué la identidad por videollamada' }).check();
    await page.getByLabel('Documento verificado').fill('CC 79555111');
    await page.getByLabel('Motivo').fill('Pérdida del celular');
    await page.getByRole('button', { name: 'Solicitar reinicio' }).click();
    await expect(page.getByText('Solicitud registrada')).toBeVisible();

    const ctxPedro = await browser.newContext();
    const pedro = await ctxPedro.newPage();
    await iniciarSesion(pedro, 'pedro@clinica.com');
    await pedro.goto('/admin/mfa');
    await pedro.getByRole('button', { name: 'Aprobar reinicio de dr.nunez@clinica.com' }).click();
    await expect(pedro.getByText('Reinicio de MFA aplicado')).toBeVisible();
    await ctxPedro.close();

    for (const t of [t1, t2]) expect((await apiQa('GET', '/yo', undefined, t)).status).toBe(401);
    const url = enlace((await correos('dr.nunez@clinica.com')).find((m) => m.Subject === T.asuntoConfigurarMfa)!.Text, '/mfa/enlace');
    await qa.reloj('2026-12-16T09:59:59');
    await page.goto(url);
    await expect(page.getByRole('link', { name: 'Iniciar sesión' }).last()).toBeVisible();
    await qa.reloj('2026-12-16T10:01:00');
    await page.goto(url);
    await expect(page.getByText(T.enlaceInvalido)).toBeVisible();

    const [ev] = await sql(`SELECT a.detalle FROM auditoria a WHERE a.accion = 'Reinicio de MFA'`);
    const ids = await sql(`SELECT correo, id FROM usuario WHERE correo IN ('laura@clinica.com','pedro@clinica.com')`);
    const id = (c: string) => ids.find((x) => x.correo === c)!.id;
    expect(ev.detalle).toMatchObject({ solicitante: id('laura@clinica.com'), aprobador: id('pedro@clinica.com'), motivo: 'Pérdida del celular', documento: 'CC 79555111' });
  });
});
