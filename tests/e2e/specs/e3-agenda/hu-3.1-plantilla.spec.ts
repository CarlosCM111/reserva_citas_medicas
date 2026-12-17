import { T } from '@medireserva/mensajes';
import { test, expect, sql, apiQa, qa, iniciarSesion, revisarAxe } from '../../fixtures/entorno';
import type { Page } from '@playwright/test';

async function lunes(page: Page, inicio: string, fin: string) {
  await page.getByRole('checkbox', { name: 'Lunes' }).check();
  await page.getByLabel('Inicio del lunes').fill(inicio);
  await page.getByLabel('Fin del lunes').fill(fin);
}

test.describe('HU-3.1 Plantilla de horario', { tag: ['@HU-3.1', '@inc1'] }, () => {
  test('TC-3.1-01 Generar 12 turnos por lunes desde la plantilla y publicarlos en ≤ 5 s', { tag: ['@TC-3.1-01', '@P2', '@E2E', '@fase3-extra'] }, async ({ page }) => {
    await iniciarSesion(page, 'dr.nunez@clinica.com');
    await page.goto('/agenda/horario');
    await page.getByLabel('Sede y especialidad').selectOption({ label: 'Sede Norte · Dermatología' });
    await page.getByLabel('Duración del turno (minutos)').fill('20');
    await page.getByLabel('Vigente desde').fill('2026-12-21');
    await lunes(page, '08:00', '12:00');
    await revisarAxe(page);
    const t0 = Date.now();
    await page.getByRole('button', { name: 'Guardar horario' }).click();
    await expect(page.getByRole('status')).toHaveText('Horario guardado. Se generarán 12 turnos (08:00 a 11:40)');
    const [m] = await sql(`SELECT id FROM medico WHERE nombre LIKE '%Núñez%'`);
    const tk = await qa.sesionApi('laura@clinica.com');
    const turnos = (await apiQa('GET', `/agenda/${m.id}/turnos?desde=2026-12-21&hasta=2027-03-31`, undefined, tk)).body as { fecha: string; hora: string }[];
    // Visibles en el buscador de pacientes dentro de los 5 s
    // La publicación tiene hasta 5 s (AC-3.1): se consulta el buscador hasta ese plazo, no una sola vez
    const derm = (await sql(`SELECT id FROM especialidad WHERE nombre = 'Dermatología'`))[0].id;
    await expect
      .poll(async () => (await apiQa('GET', `/busqueda?especialidadId=${derm}&desde=2026-12-21&hasta=2026-12-21`)).body?.entradas?.[0]?.dias?.[0]?.turnos?.length ?? 0, { timeout: Math.max(500, 5000 - (Date.now() - t0)), intervals: [250] })
      .toBe(12);
    expect(Date.now() - t0).toBeLessThanOrEqual(5000);
    expect(turnos.filter((t) => t.fecha === '21/12/2026')).toHaveLength(12);
    expect(turnos.at(-1)!.fecha).toBe('08/02/2027');
    const despues = await sql(`SELECT 1 FROM turno WHERE medico_id = $1 AND inicio >= '2027-02-14T05:00:00Z'`, [m.id]);
    expect(despues).toHaveLength(0);
  });

  test('TC-3.1-09 Rechazar el guardado sobre una versión vieja de la plantilla', { tag: ['@TC-3.1-09', '@P2'] }, async ({ page, browser }) => {
    const [m] = await sql(`SELECT id FROM medico WHERE nombre LIKE '%Núñez%'`);
    const [s] = await sql(`SELECT id FROM sede WHERE nombre = 'Sede Norte'`);
    const [e] = await sql(`SELECT id FROM especialidad WHERE nombre = 'Dermatología'`);
    const tk = await qa.sesionApi('dr.nunez@clinica.com');
    // Plantilla en versión 3
    for (let v = 0; v < 3; v++) {
      const r = await apiQa('PUT', `/agenda/${m.id}/plantilla`, { sedeId: s.id, especialidadId: e.id, duracion: 20, vigenteDesde: '2026-12-21', franjas: [{ diaSemana: 1, inicio: '08:00', fin: '12:00' }], version: v || undefined }, tk);
      expect(r.status).toBe(200);
    }
    await iniciarSesion(page, 'dr.nunez@clinica.com');
    await page.goto('/agenda/horario');
    await expect(page.getByRole('checkbox', { name: 'Lunes' })).toBeChecked();
    await expect(page.getByLabel('Fin del lunes')).toHaveValue('12:00');
    const ctx = await browser.newContext();
    const adm = await ctx.newPage();
    await iniciarSesion(adm, 'laura@clinica.com');
    await adm.goto(`/agenda/horario?medico=${m.id}`);
    await expect(adm.getByRole('checkbox', { name: 'Lunes' })).toBeChecked();
    await expect(adm.getByLabel('Fin del lunes')).toHaveValue('12:00');
    await adm.getByLabel('Fin del lunes').fill('13:00');
    await adm.getByRole('button', { name: 'Guardar horario' }).click();
    await expect(adm.getByRole('status')).toContainText('Horario guardado');
    await page.getByLabel('Fin del lunes').fill('11:00');
    await page.getByRole('button', { name: 'Guardar horario' }).click();
    await expect(page.locator('.aviso-error')).toHaveText(T.agendaModificada);
    expect((await sql(`SELECT version FROM plantilla_horario WHERE medico_id = $1`, [m.id]))[0].version).toBe(4);
    await ctx.close();
  });
});
