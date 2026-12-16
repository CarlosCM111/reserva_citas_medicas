import { test, expect, sql, iniciarSesion, apiQa } from '../../fixtures/entorno';
import { buscar, crearTurnos } from '../../fixtures/reservas';

test.describe('HU-3.2 Bloquear horarios sin citas', { tag: ['@HU-3.2', '@inc2'] }, () => {
  test('TC-3.2-01 Bloquear un día: los turnos desaparecen del buscador en ≤ 5 s sin mostrar el motivo', { tag: ['@TC-3.2-01', '@P1'] }, async ({ page, browser }) => {
    await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-22T08:00', '2026-12-22T08:20', '2026-12-23T08:00']);
    await iniciarSesion(page, 'dr.nunez@clinica.com');
    await page.goto('/agenda/bloqueos');
    await page.getByLabel('Desde').fill('2026-12-22T00:00');
    await page.getByLabel('Hasta').fill('2026-12-22T23:59');
    await page.getByLabel('Motivo (interno, no lo ven los pacientes)').fill('Congreso');
    const t0 = Date.now();
    await page.getByRole('button', { name: 'Guardar bloqueo' }).click();
    await expect(page.getByRole('status')).toBeVisible();
    const ctx = await browser.newContext();
    const pac = await ctx.newPage();
    await buscar(pac, { desde: '2026-12-22', hasta: '2026-12-23' });
    await expect(pac.getByRole('region', { name: 'Resultados' })).toBeVisible();
    expect(Date.now() - t0).toBeLessThanOrEqual(5000);
    // El rango aplicado (S-115) sí nombra el 22/12; lo que no debe haber es un día 22/12 con turnos
    const res = pac.getByRole('region', { name: 'Resultados' });
    await expect(res.getByTestId('rango')).toContainText('22/12/2026');
    await expect(res.locator('summary').filter({ hasText: '22/12/2026' })).toHaveCount(0);
    await expect(res.locator('summary').filter({ hasText: '23/12/2026' })).toHaveCount(1);
    await expect(pac.getByText('Congreso')).toHaveCount(0);
    const [e] = await sql(`SELECT id FROM especialidad WHERE nombre = 'Dermatología'`);
    const r = await apiQa('GET', `/busqueda?especialidadId=${e.id}&desde=2026-12-22&hasta=2026-12-23`);
    expect(JSON.stringify(r.body)).not.toContain('Congreso');
    expect(r.body.entradas.flatMap((x: any) => x.dias.map((d: any) => d.fecha))).not.toContain('2026-12-22');
    expect((await sql(`SELECT count(*)::int n FROM turno WHERE estado = 'Bloqueado'`))[0].n).toBe(2);
    await ctx.close();
  });
});
