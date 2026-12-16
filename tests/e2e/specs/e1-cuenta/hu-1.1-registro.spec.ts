import { T, msg } from '@medireserva/mensajes';
import { test, expect, qa, sql, correos, enlace, mensajes, apiQa, revisarAxe } from '../../fixtures/entorno';
import { ANA, PaginaRegistro } from '../../paginas/registro';

test.describe('HU-1.1 Registro de paciente', { tag: ['@HU-1.1', '@inc1'] }, () => {
  test('TC-1.1-01 Registrar paciente con datos válidos y verificar el correo', { tag: ['@TC-1.1-01', '@P1', '@E2E'] }, async ({ page }) => {
    await qa.eliminarUsuario('ana@correo.com');
    const reg = new PaginaRegistro(page);
    await reg.abrir();
    await revisarAxe(page);
    await reg.llenar(ANA);
    await reg.boton().click();
    await expect(page.getByText(T.revisaCorreo)).toBeVisible();
    const [u] = await sql(`SELECT id, correo_verificado, estado_celular FROM usuario WHERE correo = 'ana@correo.com'`);
    expect(u).toMatchObject({ correo_verificado: false, estado_celular: 'pendiente' });
    const [c] = await sql(`SELECT version, otorgado_en, ip FROM consentimiento WHERE usuario_id = $1 AND tipo = 'datos'`, [u.id]);
    expect(c.version).toBe('2026-12');
    expect(c.ip).toBeTruthy();
    const [m] = await correos('ana@correo.com');
    expect(m.Subject).toBe(T.asuntoContinuaRegistro);
    expect(m.Text).toContain('24 horas');
    expect(await mensajes('sms')).toHaveLength(0);
    await page.goto(enlace(m.Text, '/verificar-correo'));
    await expect(page.getByRole('heading', { name: 'Verifica tu celular' })).toBeVisible();
    expect((await sql(`SELECT correo_verificado FROM usuario WHERE id = $1`, [u.id]))[0].correo_verificado).toBe(true);
    await revisarAxe(page);
  });

  test('TC-1.1-02 Impedir el registro sin aceptar la política de datos', { tag: ['@TC-1.1-02', '@P1'] }, async ({ page }) => {
    const reg = new PaginaRegistro(page);
    await reg.abrir();
    await reg.llenar({ ...ANA, correo: 'sinpolitica@correo.com', documento: '52000101', acepta: false });
    await expect(reg.boton()).toBeDisabled();
    await expect(page.getByText(T.politicaObligatoria)).toBeVisible();
    const r = await apiQa('POST', '/registro', { tipoDocumento: 'CC', documento: '52000101', nombres: 'Ana', apellidos: 'Pérez', nacimiento: '1990-05-10', correo: 'sinpolitica@correo.com', celular: '+573001234567', clave: 'Medi2026Seg' });
    expect(r.status).toBe(400);
    expect(await sql(`SELECT 1 FROM usuario WHERE correo = 'sinpolitica@correo.com'`)).toHaveLength(0);
  });

  test('TC-1.1-03 Rechazar correo con formato inválido', { tag: ['@TC-1.1-03', '@P1'] }, async ({ page }) => {
    const reg = new PaginaRegistro(page);
    const resp = page.waitForResponse((r) => r.url().endsWith('/api/registro'));
    await reg.crear({ ...ANA, documento: '52000102', correo: 'ana@correo' });
    expect((await resp).status()).toBe(400);
    await expect(page.getByText(T.correoInvalido)).toBeVisible();
    expect(await sql(`SELECT 1 FROM usuario WHERE documento_canonico = '52000102'`)).toHaveLength(0);
    await revisarAxe(page);
  });

  test('TC-1.1-04 Validar el largo mínimo de la contraseña en el borde', { tag: ['@TC-1.1-04', '@P1'] }, async ({ page }) => {
    const reg = new PaginaRegistro(page);
    await reg.crear({ ...ANA, documento: '52000103', correo: 'ana.a@correo.com', clave: 'Abcdefgh1' });
    await expect(page.getByText(T.claveCorta)).toBeVisible();
    await reg.crear({ ...ANA, documento: '52000104', correo: 'ana.b@correo.com', clave: 'Abcdefgh12' });
    await expect(page.getByText(T.revisaCorreo)).toBeVisible();
  });

  test('TC-1.1-08 Rechazar nombres con emoji o sin letras', { tag: ['@TC-1.1-08', '@P1'] }, async ({ page }) => {
    const reg = new PaginaRegistro(page);
    await reg.crear({ ...ANA, documento: '52000105', correo: 'emoji@correo.com', nombres: 'María 😊' });
    await expect(page.getByText(T.nombreCaracteres)).toBeVisible();
    await reg.crear({ ...ANA, documento: '52000106', correo: 'apos@correo.com', nombres: "'" });
    await expect(page.getByText(T.nombreSinLetra)).toBeVisible();
  });

  test('TC-1.1-09 Aceptar nombres con tildes, ñ, apóstrofo, espacios externos y 60 caracteres', { tag: ['@TC-1.1-09', '@P1'] }, async ({ page }) => {
    const reg = new PaginaRegistro(page);
    await reg.crear({ ...ANA, documento: '52000107', correo: 'mariajose@correo.com', nombres: '  María José  ', apellidos: "D'Alessandro Ñúñez" });
    await expect(page.getByText(T.revisaCorreo)).toBeVisible();
    expect((await sql(`SELECT nombres, apellidos FROM usuario WHERE correo = 'mariajose@correo.com'`))[0]).toEqual({ nombres: 'María José', apellidos: "D'Alessandro Ñúñez" });
    await reg.crear({ ...ANA, documento: '52000108', correo: 'a60@correo.com', nombres: 'A'.repeat(60) });
    await expect(page.getByText(T.revisaCorreo)).toBeVisible();
    const resp = page.waitForResponse((r) => r.url().endsWith('/api/registro'));
    await reg.crear({ ...ANA, documento: '52000109', correo: 'a61@correo.com', nombres: 'A'.repeat(61) });
    expect((await resp).status()).toBe(400);
    await expect(page.getByText(msg('MSG-02'))).toBeVisible();
  });

  test('TC-1.1-10 Rechazar celulares no móviles o extranjeros', { tag: ['@TC-1.1-10', '@P1'] }, async ({ page }) => {
    const reg = new PaginaRegistro(page);
    for (const [i, celular] of ['+57 601 234 5678', '+1 900 555 0100'].entries()) {
      await test.step(celular, async () => {
        await reg.crear({ ...ANA, documento: `5200011${i}`, correo: `cel${i}@correo.com`, celular });
        await expect(page.getByText(T.celularInvalido)).toBeVisible();
      });
    }
    expect(await sql(`SELECT 1 FROM usuario WHERE correo LIKE 'cel_@correo.com'`)).toHaveLength(0);
  });

  test('TC-1.1-20 Rechazar el enlace de verificación vencido en el borde de 24 h', { tag: ['@TC-1.1-20', '@P1', '@reloj'] }, async ({ page }) => {
    await qa.reloj('2026-12-14T10:00:00');
    const reg = new PaginaRegistro(page);
    await reg.crear({ ...ANA, documento: '52000120', correo: 'borde1@correo.com' });
    await expect(page.getByText(T.revisaCorreo)).toBeVisible();
    await reg.crear({ ...ANA, documento: '52000121', correo: 'borde2@correo.com' });
    await expect(page.getByText(T.revisaCorreo)).toBeVisible();
    const e1 = enlace((await correos('borde1@correo.com'))[0].Text, '/verificar-correo');
    const e2 = enlace((await correos('borde2@correo.com'))[0].Text, '/verificar-correo');
    await qa.reloj('2026-12-15T09:59:59');
    await page.goto(e1);
    await expect(page.getByRole('heading', { name: 'Verifica tu celular' })).toBeVisible();
    await expect(page.getByTestId('celular-actual')).toBeVisible();
    await page.goto('about:blank');
    await page.context().clearCookies();
    await qa.reloj('2026-12-15T10:01:00');
    await page.goto(e2);
    await expect(page.getByText(T.enlaceVencido)).toBeVisible();
    await expect(page.getByRole('button', { name: T.reenviarVerificacion })).toBeVisible();
  });

  test('TC-1.1-21 Normalizar a formato E.164 el celular escrito con guiones', { tag: ['@TC-1.1-21', '@P1'] }, async ({ page }) => {
    const reg = new PaginaRegistro(page);
    await reg.crear({ tipo: 'CC', documento: '52111222', nombres: 'Sofía', apellidos: 'Rojas', nacimiento: '1995-03-03', correo: 'sofia@correo.com', celular: '300-123-4567', clave: 'Medi2026Seg' });
    await expect(page.getByText(T.revisaCorreo)).toBeVisible();
    await page.goto(enlace((await correos('sofia@correo.com'))[0].Text, '/verificar-correo'));
    await expect(page.getByRole('heading', { name: 'Verifica tu celular' })).toBeVisible();
    await expect(page.getByTestId('celular-actual')).toHaveText('+57 300 123 4567');
    expect((await sql(`SELECT celular_e164 FROM usuario WHERE correo = 'sofia@correo.com'`))[0].celular_e164).toBe('+573001234567');
    await revisarAxe(page);
  });
});
