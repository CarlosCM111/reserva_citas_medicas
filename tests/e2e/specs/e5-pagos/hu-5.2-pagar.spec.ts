import { msg, T } from '@medireserva/mensajes';
import { test, expect, sql, qa, iniciarSesion, apiQa, correos } from '../../fixtures/entorno';
import { buscar, crearTurnos, estadoTurno, pagarEnPantalla, pasarela, TARJETA } from '../../fixtures/reservas';
import type { Page } from '@playwright/test';

let turno: string;
/** Ana inicia sesión y retiene el 16/12/2026 09:00 (primer día abierto en el buscador) a la hora simulada indicada. */
async function anaRetiene(page: Page) {
  await iniciarSesion(page, 'ana@correo.com');
  await buscar(page);
  await page.getByRole('button', { name: '09:00 Disponible' }).first().click();
  await page.waitForURL(/\/reserva\//);
  await expect(page.getByRole('button', { name: 'Pagar' })).toBeEnabled();
}
const bancoPulsa = async (page: Page, boton: 'Aprobar' | 'Rechazar' | 'Cancelar') => {
  await expect(page.getByRole('heading', { name: 'Banco de pruebas' })).toBeVisible();
  await page.getByRole('button', { name: boton }).click();
  await page.waitForURL(/\/reserva\//);
};

test.describe('HU-5.2 y HU-5.4 Pagar con tarjeta y fallos de la pasarela', { tag: ['@HU-5.2', '@inc2'] }, () => {
  test.beforeEach(async () => {
    [turno] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-16T09:00', '2026-12-16T09:20', '2026-12-16T09:40', '2026-12-16T10:00']);
  });

  test('TC-5.2-01 Pago particular aprobado: cita Confirmada con código', { tag: ['@TC-5.2-01', '@TC-5.2-26', '@P1'] }, async ({ page }) => {
    await anaRetiene(page);
    await expect(page.getByTestId('resumen')).toContainText('85.000 COP');
    await expect(page.getByText(T.pagoParticular)).toBeVisible();
    await pagarEnPantalla(page, TARJETA.aprobada);
    await expect(page.getByRole('heading', { name: 'Cita confirmada' })).toBeVisible();
    await expect(page.getByTestId('codigo')).toHaveText('MR-2026-000123');
    await expect(page.getByTestId('aviso-correo')).toContainText('Te enviamos el detalle de la cita a a***@correo.com');
    await expect(page.getByRole('link', { name: 'Abrir mi correo' })).toHaveAttribute('href', /^http/);
    const [p] = await sql(`SELECT estado, monto, ultimos4, franquicia, token FROM pago`);
    expect(p).toMatchObject({ estado: 'Aprobado', monto: 85000, ultimos4: '1111', franquicia: 'VISA', token: null });
    expect(await estadoTurno(turno)).toBe('Ocupado');
    expect((await correos('ana@correo.com')).some((c) => c.Subject.includes('MR-2026-000123') || c.Text.includes('MR-2026-000123'))).toBe(true);
  });

  test('TC-5.2-02 Rechazo por fondos: quedan 2 intentos y la cuenta sigue', { tag: ['@TC-5.2-02', '@P1'] }, async ({ page }) => {
    await anaRetiene(page);
    await qa.reloj('2026-12-15T10:04:00');
    await page.reload();
    await pagarEnPantalla(page, TARJETA.fondos);
    await expect(page.getByText(T.bancoRechazo).first()).toBeVisible();
    await expect(page.getByText('Intentos restantes: 2')).toBeVisible();
    await expect(page.getByRole('timer')).toHaveText(/Tiempo restante: 0(6:00|5:5\d)/);
  });

  test('TC-5.2-11 3-D Secure aprobado en el banco confirma la cita', { tag: ['@TC-5.2-11', '@P1'] }, async ({ page }) => {
    await anaRetiene(page);
    await qa.reloj('2026-12-15T10:05:00');
    await pagarEnPantalla(page, TARJETA.tresDS);
    await qa.reloj('2026-12-15T10:06:30');
    await bancoPulsa(page, 'Aprobar');
    await expect(page.getByTestId('codigo')).toHaveText('MR-2026-000123');
    const [p] = await sql(`SELECT historial FROM pago`);
    expect(p.historial.map((h: any) => h.a)).toEqual(['En autenticación', 'Aprobado']);
  });

  test('TC-5.2-17 El banco rechaza la autenticación: quedan 2 intentos', { tag: ['@TC-5.2-17', '@P1'] }, async ({ page }) => {
    await anaRetiene(page);
    await qa.reloj('2026-12-15T10:02:00');
    await pagarEnPantalla(page, TARJETA.tresDS);
    await qa.reloj('2026-12-15T10:03:00');
    await bancoPulsa(page, 'Rechazar');
    await expect(page.getByText(T.bancoRechazo).first()).toBeVisible();
    await expect(page.getByText('Intentos restantes: 2')).toBeVisible();
  });

  test('TC-5.2-18 Cancelar en la página del banco cuenta como rechazo', { tag: ['@TC-5.2-18', '@P1'] }, async ({ page }) => {
    await anaRetiene(page);
    await qa.reloj('2026-12-15T10:02:00');
    await pagarEnPantalla(page, TARJETA.tresDS);
    await bancoPulsa(page, 'Cancelar');
    await expect(page.getByText(T.bancoRechazo).first()).toBeVisible();
    await expect(page.getByText('Intentos restantes: 2')).toBeVisible();
    expect((await pasarela.estado()).creadas).toBe(1);
  });

  test('TC-5.2-23 Cancelar en el banco durante la extensión: MSG-18 y el turno queda libre', { tag: ['@TC-5.2-23', '@P1'] }, async ({ page, browser }) => {
    await anaRetiene(page);
    await qa.reloj('2026-12-15T10:09:30');
    await pagarEnPantalla(page, TARJETA.tresDS);
    await qa.reloj('2026-12-15T10:10:30');
    await bancoPulsa(page, 'Cancelar');
    await expect(page.locator('.aviso[role=alert]')).toContainText(msg('MSG-18'));
    await qa.reloj('2026-12-15T10:10:35');
    const ctx = await browser.newContext();
    const luis = await ctx.newPage();
    await buscar(luis);
    await expect(luis.getByRole('button', { name: '09:00 Disponible' })).toBeVisible({ timeout: 5000 });
    await ctx.close();
  });

  test('TC-5.2-25 Con PAR-09 = 1 cancelar en el banco libera el turno', { tag: ['@TC-5.2-25', '@P2'] }, async ({ page }) => {
    await qa.reloj('2026-12-15T09:59:00');
    const laura = await qa.sesionApi('laura@clinica.com');
    const v = (await apiQa('GET', '/parametros', undefined, laura)).body.version;
    expect((await apiQa('PUT', '/parametros', { version: v, cambios: { 'PAR-09': 1 } }, laura)).status).toBe(200);
    await qa.reloj('2026-12-15T10:00:00');
    await anaRetiene(page);
    await qa.reloj('2026-12-15T10:02:00');
    await pagarEnPantalla(page, TARJETA.tresDS);
    await qa.reloj('2026-12-15T10:03:00');
    await bancoPulsa(page, 'Cancelar');
    await expect(page.locator('.aviso[role=alert]')).toContainText('No pudimos procesar tu pago. El turno se liberó');
    await expect(page.getByRole('button', { name: 'Pagar' })).toHaveCount(0);
  });

  test('TC-5.4-01 Sin respuesta de la pasarela: verificación en pantalla y por correo', { tag: ['@TC-5.4-01', '@P1', '@HU-5.4'] }, async ({ page }) => {
    await anaRetiene(page);
    await pasarela.control({ sinRespuesta: true });
    await qa.reloj('2026-12-15T10:03:00');
    await pagarEnPantalla(page, TARJETA.aprobada);
    await expect(page.getByText(T.sinRespuestaBanco(30))).toBeVisible({ timeout: 20_000 });
    expect(await estadoTurno(turno)).toBe('Libre');
    const c = await correos('ana@correo.com');
    expect(c.some((x) => x.Text.includes(T.sinRespuestaBanco(30)))).toBe(true);
    const tk = await qa.sesionApi('ana@correo.com');
    await qa.reloj('2026-12-15T10:04:00');
    const [otro] = await sql(`SELECT id FROM turno WHERE id <> $1 LIMIT 1`, [turno]);
    expect((await apiQa('POST', '/retenciones', { turnoId: otro.id }, tk)).status).toBe(409);
  });

  test('TC-5.4-02 El cliente pierde la respuesta: Mis citas muestra la cita Confirmada', { tag: ['@TC-5.4-02', '@P1', '@HU-5.4'] }, async ({ page }) => {
    await anaRetiene(page);
    await page.route('**/api/retenciones/*/pagos', async (r) => {
      await r.fetch();
      await r.abort('internetdisconnected');
    });
    await pagarEnPantalla(page, TARJETA.aprobada).catch(() => undefined);
    await page.unroute('**/api/retenciones/*/pagos');
    await page.goto('/mis-citas');
    await expect(page.getByRole('tabpanel')).toContainText('Confirmada');
    await expect(page.getByRole('button', { name: 'Pagar' })).toHaveCount(0);
  });

  test('TC-5.4-03 Regreso del banco desde otra red: se consulta por referencia', { tag: ['@TC-5.4-03', '@P2', '@HU-5.4'] }, async ({ page }) => {
    await anaRetiene(page);
    await pagarEnPantalla(page, TARJETA.tresDS);
    await expect(page.getByRole('heading', { name: 'Banco de pruebas' })).toBeVisible();
    // Cambio de red: el navegador pierde la conexión un momento y vuelve
    await page.context().setOffline(true);
    await page.context().setOffline(false);
    await bancoPulsa(page, 'Aprobar');
    await expect(page.getByRole('heading', { name: 'Cita confirmada' })).toBeVisible();
  });

  test('TC-5.4-04 Pago Pendiente: al recargar se ve el proceso y un segundo pago se rechaza', { tag: ['@TC-5.4-04', '@P1', '@HU-5.4'] }, async ({ page }) => {
    await anaRetiene(page);
    await pasarela.control({ pendiente: true });
    await pagarEnPantalla(page, TARJETA.aprobada);
    await page.reload();
    await expect(page.getByText(T.procesandoPago)).toBeVisible();
    const id = page.url().split('/reserva/')[1].split('?')[0];
    const tk = await qa.sesionApi('ana@correo.com');
    const tok = (await (await fetch(`${process.env.SIMULADORES_URL ?? 'http://localhost:4100'}/pasarela/tokens`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ numero: TARJETA.aprobada }) })).json() as any).token;
    const r = await apiQa('POST', `/retenciones/${id}/pagos`, { token: tok }, tk);
    expect(r.status).toBe(409);
    expect((await pasarela.estado()).creadas).toBe(1);
  });

  test('TC-5.4-07 Circuito abierto: el turno sigue apartado y el pago vuelve al cerrarse', { tag: ['@TC-5.4-07', '@P1', '@HU-5.4'] }, async ({ page }) => {
    await anaRetiene(page);
    await qa.reloj('2026-12-15T10:05:00');
    await qa.breaker('pasarela', true);
    await qa.reloj('2026-12-15T10:05:30');
    await page.reload();
    await expect(page.getByText('El pago no está disponible por ahora. Tu turno sigue apartado hasta las 10:10')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Pagar' })).toBeDisabled();
    await qa.breaker('pasarela', false);
    await qa.reloj('2026-12-15T10:07:00');
    await page.reload();
    await pagarEnPantalla(page, TARJETA.aprobada);
    await expect(page.getByRole('heading', { name: 'Cita confirmada' })).toBeVisible();
  });

  test('TC-8.1-01 Confirmación: correo con PDF y WhatsApp entregados en ≤ 2 min', { tag: ['@TC-8.1-01', '@P1', '@E2E', '@fase3-extra'] }, async ({ page }) => {
    await crearTurnos('Ortiz', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    await sql(`UPDATE usuario SET whatsapp_activo = true WHERE correo = 'ana@correo.com'`);
    await iniciarSesion(page, 'ana@correo.com');
    await buscar(page, { medico: 'Ortiz' });
    await page.getByRole('button', { name: '09:00 Disponible' }).click();
    await page.waitForURL(/\/reserva\//);
    const t0 = Date.now();
    await pagarEnPantalla(page, TARJETA.aprobada);
    await expect(page.getByTestId('codigo')).toBeVisible();
    const codigo = (await page.getByTestId('codigo').textContent())!;
    const c = await correos('ana@correo.com');
    const comp = c.find((x) => x.Subject.includes(codigo) || x.Text.includes(codigo))!;
    expect(comp.Text).toContain('Cancelación gratuita hasta el 17/12/2026 a las 09:00');
    const MAILPIT = process.env.MAILPIT_URL ?? 'http://localhost:8025';
    const busq = (await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(codigo)}`)).json()) as { messages: { ID: string }[] };
    const det = (await (await fetch(`${MAILPIT}/api/v1/message/${busq.messages[0].ID}`)).json()) as { Attachments: { ContentType: string }[] };
    expect(det.Attachments.some((a) => a.ContentType === 'application/pdf')).toBe(true);
    const wa = (await (await fetch(`${process.env.SIMULADORES_URL ?? 'http://localhost:4100'}/control/whatsapp/mensajes`)).json()) as { texto: string }[];
    const m = wa.find((x) => x.texto.includes(codigo));
    expect(m?.texto).toContain('Cancelación gratuita hasta el 17/12/2026 a las 09:00');
    expect(Date.now() - t0).toBeLessThanOrEqual(120_000);
  });
});
