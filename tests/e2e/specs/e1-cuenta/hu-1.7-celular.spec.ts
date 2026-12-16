import { T } from '@medireserva/mensajes';
import { test, expect, qa, sql, mensajes, iniciarSesion, revisarAxe } from '../../fixtures/entorno';
import { buscar, crearTurnos, pagarEnPantalla, TARJETA } from '../../fixtures/reservas';
import type { Page } from '@playwright/test';

const CEL = '+573001234567';
const ultimoCodigo = async (canal: 'sms' | 'voz', numero: string) => (await mensajes(canal, numero)).filter((m) => m.resultado === 'enviado').at(-1)!.codigo!;
const enviarSms = (page: Page) => page.getByRole('button', { name: /Enviar código por SMS|Pedir otro código/ }).click();
async function ingresar(page: Page, codigo: string) {
  await page.getByLabel('Código de 6 dígitos').fill(codigo);
  await page.getByRole('button', { name: 'Verificar' }).click();
}

/** Crea pacientes con correo verificado y celular pendiente; clave de prueba igual a la de Ana. */
async function pacientes(prefijo: string, n: number, celular = '+573009990000') {
  await sql(
    `INSERT INTO usuario (id, tipo_doc, documento_canonico, documento_original, nombres, apellidos, nacimiento, correo, correo_verificado, celular_e164, estado_celular, hash_clave, rol, creado_en)
     SELECT gen_random_uuid(), 'CC', $1 || i, $1 || i, 'Prueba', 'Formato', '1990-01-01', $1 || i || '@correo.com', true, $2, 'pendiente',
            (SELECT hash_clave FROM usuario WHERE correo = 'ana@correo.com'), 'paciente', now() FROM generate_series(1, $3) i`,
    [prefijo, celular, n],
  );
  return Array.from({ length: n }, (_, i) => `${prefijo}${i + 1}@correo.com`);
}

test.describe('HU-1.7 Verificar el celular', { tag: ['@HU-1.7', '@inc1'] }, () => {
  test('TC-1.7-01 Verificar el celular con el código correcto dentro de la vigencia', { tag: ['@TC-1.7-01', '@P1', '@reloj'] }, async ({ page }) => {
    await qa.reloj('2026-12-15T10:00:00');
    await iniciarSesion(page, 'marta@correo.com');
    await expect(page.getByRole('heading', { name: 'Verifica tu celular' })).toBeVisible();
    await revisarAxe(page);
    await enviarSms(page);
    await expect(page.getByRole('status')).toContainText('+57 300 123 4576');
    await qa.reloj('2026-12-15T10:09:59');
    await ingresar(page, await ultimoCodigo('sms', '+573001234576'));
    await expect(page).toHaveURL(/\/mis-citas$/);
    expect((await sql(`SELECT estado_celular FROM usuario WHERE correo = 'marta@correo.com'`))[0].estado_celular).toBe('verificado');
    const yo = await page.request.get('/api/yo');
    expect((await yo.json()).estadoCuenta).toBe('Activa');
  });

  test('TC-1.7-02 Rechazar el código vencido en el borde de 10 min', { tag: ['@TC-1.7-02', '@P1', '@reloj'] }, async ({ page }) => {
    await qa.reloj('2026-12-15T10:00:00');
    await iniciarSesion(page, 'marta@correo.com');
    await enviarSms(page);
    await expect(page.getByRole('status')).toBeVisible();
    await qa.reloj('2026-12-15T10:10:01');
    await ingresar(page, await ultimoCodigo('sms', '+573001234576'));
    await expect(page.locator('.aviso-error')).toHaveText(T.codigoVencido);
    await expect(page.getByRole('button', { name: 'Pedir otro código' })).toBeEnabled();
  });

  test('TC-1.7-05 Ofrecer el código por llamada tras 2 SMS sin verificar', { tag: ['@TC-1.7-05', '@P1', '@reloj'] }, async ({ page }) => {
    await qa.reloj('2026-12-15T10:00:00');
    await iniciarSesion(page, 'marta@correo.com');
    await enviarSms(page);
    await expect(page.getByRole('status')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Recibir el código por llamada' })).toHaveCount(0);
    await qa.avanzar(60);
    await enviarSms(page);
    await expect(page.getByRole('button', { name: 'Recibir el código por llamada' })).toBeVisible();
    await qa.avanzar(60);
    await page.getByRole('button', { name: 'Recibir el código por llamada' }).click();
    await expect(page.getByRole('status')).toContainText('llamaremos');
    const codigo = await ultimoCodigo('voz', '+573001234576');
    expect(codigo).toMatch(/^\d{6}$/);
    await ingresar(page, codigo);
    await expect(page).toHaveURL(/\/mis-citas$/);
    expect((await sql(`SELECT count(*)::int n FROM envio_codigo WHERE numero = '+573001234576' AND dia_sede = '2026-12-15' AND exito`))[0].n).toBe(3);
  });

  test('TC-1.7-08 Corregir un número mal digitado antes de pedir el código', { tag: ['@TC-1.7-08', '@P1'] }, async ({ page }) => {
    await iniciarSesion(page, 'marta@correo.com');
    await expect(page.getByTestId('celular-actual')).toHaveText('+57 300 123 4576');
    await page.getByLabel('Celular').fill('+57 300 123 4567');
    await enviarSms(page);
    await expect(page.getByRole('status')).toContainText('+57 300 123 4567');
    expect(await mensajes('sms', CEL)).toHaveLength(1);
    expect(await mensajes('sms', '+573001234576')).toHaveLength(0);
  });

  test('TC-1.7-09 Activar la cuenta con celular sin verificar si SMS y voz están caídos', { tag: ['@TC-1.7-09', '@P1'] }, async ({ page }) => {
    await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-16T09:00']);
    await qa.breaker('verificador:sms', true);
    await qa.breaker('verificador:voz', true);
    await iniciarSesion(page, 'marta@correo.com');
    await expect(page.getByText(T.proveedorCaido)).toBeVisible();
    await expect(page.getByText(T.sinVerificar)).toBeVisible();
    expect((await sql(`SELECT estado_celular FROM usuario WHERE correo = 'marta@correo.com'`))[0].estado_celular).toBe('sin_verificar');
    // Paso 2: la reserva funciona con el celular sin verificar
    await buscar(page);
    await page.getByRole('button', { name: '09:00 Disponible' }).click();
    await page.waitForURL(/\/reserva\//);
    await pagarEnPantalla(page, TARJETA.aprobada);
    await expect(page.getByRole('heading', { name: 'Cita confirmada' })).toBeVisible();
    await page.goto('/cuenta');
    await page.getByRole('checkbox', { name: 'WhatsApp' }).click();
    await expect(page.locator('.aviso-error')).toHaveText(T.verificaCelularWhatsapp);
    await page.getByRole('button', { name: 'Cerrar sesión' }).click();
    await qa.breaker('verificador:sms', false);
    await qa.breaker('verificador:voz', false);
    await iniciarSesion(page, 'marta@correo.com');
    await expect(page.getByRole('heading', { name: 'Verifica tu celular' })).toBeVisible();
  });

  test('TC-1.7-12 Aceptar y normalizar los formatos admitidos del celular', { tag: ['@TC-1.7-12', '@P1'] }, async ({ browser }) => {
    const cuentas = await pacientes('formato', 4);
    const formatos = ['3001234567', '(300) 123-4567', '57 300 123 4567', '+57-300-123-4567'];
    for (const [i, f] of formatos.entries()) {
      await test.step(f, async () => {
        const ctx = await browser.newContext();
        const page = await ctx.newPage();
        await iniciarSesion(page, cuentas[i], 'Medi2026Seg');
        await expect(page.getByRole('heading', { name: 'Verifica tu celular' })).toBeVisible();
        await page.getByLabel('Celular').fill(f);
        await enviarSms(page);
        await expect(page.getByRole('status')).toContainText('+57 300 123 4567');
        expect((await sql(`SELECT celular_e164 FROM usuario WHERE correo = $1`, [cuentas[i]]))[0].celular_e164).toBe(CEL);
        await ctx.close();
      });
    }
    expect((await mensajes('sms')).filter((m) => m.numero === CEL)).toHaveLength(4);
    expect((await sql(`SELECT count(*)::int n FROM envio_codigo WHERE numero = $1 AND dia_sede = '2026-12-15' AND exito`, [CEL]))[0].n).toBe(4);
  });

  test('TC-1.7-17 Aceptar el prefijo 57 sin "+" y los espacios externos', { tag: ['@TC-1.7-17', '@P1'] }, async ({ browser }) => {
    const cuentas = await pacientes('prefijo', 2);
    for (const [i, f] of ['573001234567', ' +57 300 123 4567 '].entries()) {
      await test.step(JSON.stringify(f), async () => {
        const ctx = await browser.newContext();
        const page = await ctx.newPage();
        await iniciarSesion(page, cuentas[i], 'Medi2026Seg');
        await page.getByLabel('Celular').fill(f);
        await enviarSms(page);
        await expect(page.getByRole('status')).toContainText('+57 300 123 4567');
        await expect(page.getByLabel('Celular')).toHaveValue('+57 300 123 4567');
        expect((await sql(`SELECT celular_e164 FROM usuario WHERE correo = $1`, [cuentas[i]]))[0].celular_e164).toBe(CEL);
        await ctx.close();
      });
    }
    expect((await mensajes('sms')).filter((m) => m.numero === CEL)).toHaveLength(2);
  });
});
