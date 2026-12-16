import { test, expect, sql, qa, iniciarSesion, correos } from '../../fixtures/entorno';
import { citaEpsApi, citaPagadaApi, crearTurnos, estadoTurno, fijarConvenio, pasarela, simEps } from '../../fixtures/reservas';
import type { Page } from '@playwright/test';

/** Abre "Mis citas" y pulsa la acción de cancelar de la cita con el código dado. */
async function abrirCancelacion(page: Page, codigo: string, accion: string) {
  await page.goto('/mis-citas');
  const tarjeta = page.locator(`[data-codigo="${codigo}"]`);
  await tarjeta.getByRole('button', { name: accion, exact: true }).click();
  return tarjeta.getByRole('dialog', { name: 'Cancelar cita' });
}

test.describe('HU-6.2 Cancelar mi cita', { tag: ['@HU-6.2', '@inc3'] }, () => {
  test('TC-6.2-01 Con 24 h exactas: "Te devolveremos 85.000 COP" y Cancelada por paciente', { tag: ['@TC-6.2-01', '@P1', '@E2E'] }, async ({ page }) => {
    const [turno] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const c = await citaPagadaApi('ana@correo.com', turno);
    await qa.reloj('2026-12-17T09:00:00');
    await iniciarSesion(page, 'ana@correo.com');
    const dialogo = await abrirCancelacion(page, c.codigo, 'Cancelar sin costo');
    await expect(dialogo.getByTestId('cotizacion')).toHaveText('Te devolveremos 85.000 COP');
    await dialogo.getByRole('button', { name: 'Confirmar cancelación' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Tu cita fue cancelada' })).toBeVisible();
    expect((await sql(`SELECT estado FROM cita WHERE id = $1`, [c.citaId]))[0].estado).toBe('Cancelada por paciente');
    expect((await sql(`SELECT monto FROM reembolso`))[0].monto).toBe(85000);
    expect(await estadoTurno(turno)).toBe('Libre');
  });

  test('TC-6.2-10 Reembolso parcial con PAR-11 = 33 %: 56.953 COP en pantalla y en la pasarela', { tag: ['@TC-6.2-10', '@P1'] }, async ({ page }) => {
    await sql(`UPDATE parametro_conjunto SET valores = jsonb_set(valores, '{PAR-11}', '33')`);
    await sql(`UPDATE tarifa SET valor = 85005 WHERE especialidad_id = (SELECT id FROM especialidad WHERE nombre = 'Dermatología')`);
    const [turno] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const c = await citaPagadaApi('ana@correo.com', turno);
    await qa.reloj('2026-12-17T23:00:00');
    await iniciarSesion(page, 'ana@correo.com');
    const dialogo = await abrirCancelacion(page, c.codigo, 'Cancelar');
    await expect(dialogo.getByTestId('cotizacion')).toHaveText('Te devolveremos 56.953 COP');
    await dialogo.getByRole('button', { name: 'Confirmar cancelación' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Tu cita fue cancelada' })).toBeVisible();
    await qa.procesar();
    await expect.poll(async () => (await pasarela.transacciones()).find((t) => t.monto === 85005)?.reembolsos[0]?.monto, { timeout: 10_000 }).toBe(56953);
  });

  test('TC-6.2-12 Cita EPS: reembolso de 14.875 y, sin respuesta de la EPS, bandeja de conciliación EPS', { tag: ['@TC-6.2-12', '@P1', '@E2E'] }, async ({ page }) => {
    await fijarConvenio('EPS Andina', 'Dermatología', { valor: 17.5, autorizacion: true });
    const [turno] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const c = await citaEpsApi('ana@correo.com', turno, 'AUT-2026-778899');
    await simEps.control({ modo: 'caida' });
    await iniciarSesion(page, 'ana@correo.com');
    const dialogo = await abrirCancelacion(page, c.codigo, 'Cancelar sin costo');
    await expect(dialogo.getByTestId('cotizacion')).toHaveText('Te devolveremos 14.875 COP');
    await dialogo.getByRole('button', { name: 'Confirmar cancelación' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Tu cita fue cancelada' })).toBeVisible();
    expect((await sql(`SELECT monto FROM reembolso`))[0].monto).toBe(14875);
    for (const h of ['10:01:00', '10:05:00', '10:15:00']) await qa.reloj(`2026-12-15T${h}`);
    await iniciarSesion(page, 'laura@clinica.com');
    const r = await page.request.get('/api/admin/eps/anulaciones');
    const cuerpo = await r.json();
    expect(cuerpo.anulaciones[0]).toMatchObject({ autorizacion: 'AUT-2026-778899', estado: 'pendiente_gestion', eps: 'EPS Andina' });
  });

  test('TC-6.4-01 Reembolso total completado: correo exacto y "Reembolsado" en Mis citas', { tag: ['@TC-6.4-01', '@P1', '@E2E'] }, async ({ page }) => {
    const [turno] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const c = await citaPagadaApi('ana@correo.com', turno);
    await iniciarSesion(page, 'ana@correo.com');
    const dialogo = await abrirCancelacion(page, c.codigo, 'Cancelar sin costo');
    await dialogo.getByRole('button', { name: 'Confirmar cancelación' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Tu cita fue cancelada' })).toBeVisible();
    await qa.procesar();
    await expect.poll(async () => (await sql(`SELECT estado FROM pago WHERE cita_id = $1`, [c.citaId]))[0].estado, { timeout: 10_000 }).toBe('Reembolsado');
    const lista = await correos('ana@correo.com', 3);
    expect(lista.some((x) => x.Text.includes('Te devolvimos 85.000 COP a tu tarjeta terminada en 1111. Puede tardar hasta 10 días hábiles en verse en tu extracto'))).toBe(true);
    await page.reload();
    await page.getByRole('tab', { name: 'Historial' }).click();
    await expect(page.getByRole('tabpanel')).toContainText('Reembolsado 85.000 COP');
  });
});
