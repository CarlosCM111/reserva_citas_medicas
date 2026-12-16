/**
 * HU-6.1 Mis citas en pantalla (automatización V7 de TC-6.1-01 a 08; TC-6.1-09 está en la API).
 */
import type { Page } from '@playwright/test';
import { T } from '@medireserva/mensajes';
import { test, expect, sql, qa, apiQa, iniciarSesion } from '../../fixtures/entorno';
import { citaPagadaApi, crearTurnos, pasarela, marcaSimulada } from '../../fixtures/reservas';

let n = 0;
/** Cita de Ana creada en la BD con el estado dado (fechas pasadas o datos que la pantalla no puede crear). */
async function citaSql(inicio: string, estado: string, o: { medico?: string; reprogramaciones?: number; plazo?: string; correo?: string } = {}) {
  const [t] = await crearTurnos(o.medico ?? 'Núñez', 'Sede Norte', 'Dermatología', [inicio]);
  await sql(`UPDATE turno SET estado = 'Ocupado' WHERE id = $1`, [t]);
  const [c] = await sql(
    `INSERT INTO cita (id, codigo, turno_id, paciente_id, estado, monto, reprogramaciones, plazo_respuesta, creada_en, actualizada_en)
     VALUES (gen_random_uuid(), $1, $2, (SELECT id FROM usuario WHERE correo = $3), $4, 85000, $5,
             CASE WHEN $6::text IS NULL THEN NULL ELSE ($6::timestamp AT TIME ZONE 'America/Bogota') END, now(), now()) RETURNING id, codigo`,
    [`MR-2026-8${String(++n).padStart(5, '0')}`, t, o.correo ?? 'ana@correo.com', estado, o.reprogramaciones ?? 0, o.plazo ?? null],
  );
  return c as { id: string; codigo: string };
}
const tarjeta = (page: Page, codigo: string) => page.locator(`[data-codigo="${codigo}"]`);
const pestana = async (page: Page, nombre: 'Próximas' | 'Historial') => {
  await page.getByRole('tab', { name: nombre }).click();
  const panel = page.getByRole('tabpanel', { name: nombre });
  await expect(panel).toBeVisible();
  return panel;
};
const acciones = async (page: Page, codigo: string) => {
  const t = tarjeta(page, codigo);
  if (!(await t.getByLabel('Acciones').count())) return [];
  return (await t.getByLabel('Acciones').locator('a, button').allTextContents()).map((x) => x.trim());
};

test.describe('HU-6.1 Mis citas (V7, pantalla)', { tag: ['@HU-6.1', '@inc4'] }, () => {
  test('TC-6.1-01 Próximas e Historial según estado, con "Acción requerida" y el reembolso de la cancelada', { tag: ['@TC-6.1-01', '@P2'] }, async ({ page }) => {
    const [t18, t21] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00', '2026-12-21T09:00']);
    const conf = await citaPagadaApi('ana@correo.com', t18);
    const canc = await citaPagadaApi('ana@correo.com', t21);
    const tk = await qa.sesionApi('ana@correo.com');
    expect((await apiQa('POST', `/citas/${canc.citaId}/cancelar`, {}, tk)).status).toBe(200);
    await qa.procesar();
    const repro = await citaSql('2026-12-23T09:00', 'Reprogramación requerida', { medico: 'Peña', plazo: '2026-12-18T10:00' });
    const at1 = await citaSql('2026-12-10T09:00', 'Atendida');
    const at2 = await citaSql('2026-12-01T09:00', 'Atendida');
    await iniciarSesion(page, 'ana@correo.com');
    await page.goto('/mis-citas');
    const prox = await pestana(page, 'Próximas');
    await expect(prox.locator('[data-codigo]')).toHaveCount(2);
    expect(await prox.locator('[data-codigo]').evaluateAll((xs) => xs.map((x) => x.getAttribute('data-codigo')))).toEqual([conf.codigo, repro.codigo]);
    await expect(tarjeta(page, repro.codigo)).toContainText(T.accionRequerida);
    await expect(tarjeta(page, repro.codigo)).toContainText('Plazo: 18/12/2026 10:00');
    const hist = await pestana(page, 'Historial');
    await expect(hist.locator('[data-codigo]')).toHaveCount(3);
    expect(await hist.locator('[data-codigo]').evaluateAll((xs) => xs.map((x) => x.getAttribute('data-codigo')))).toEqual([canc.codigo, at1.codigo, at2.codigo]);
    await expect(tarjeta(page, canc.codigo)).toContainText('Reembolsado 85.000 COP');
    await expect(tarjeta(page, at1.codigo)).toContainText('Atendida');
  });

  test('TC-6.1-02 Acciones según antelación, reprogramaciones y estado (tabla de AC-6.1-02)', { tag: ['@TC-6.1-02', '@P2'] }, async ({ page }) => {
    const a = await citaSql('2026-12-18T09:00', 'Confirmada');
    const b = await citaSql('2026-12-16T08:00', 'Confirmada', { medico: 'Ortiz' });
    const c = await citaSql('2026-12-18T09:00', 'Confirmada', { medico: 'Peña', reprogramaciones: 1 });
    const d = await citaSql('2026-12-10T09:00', 'Atendida');
    const e = await citaSql('2026-12-18T09:00', 'Reprogramación requerida', { medico: 'Álvarez', plazo: '2026-12-18T07:00' });
    await iniciarSesion(page, 'ana@correo.com');
    await page.goto('/mis-citas');
    await expect(tarjeta(page, a.codigo)).toBeVisible();
    expect(await acciones(page, a.codigo)).toEqual(['Cancelar sin costo', 'Reprogramar']);
    expect(await acciones(page, b.codigo)).toEqual(['Cancelar (sin reembolso)']);
    expect(await acciones(page, c.codigo)).toEqual(['Cancelar sin costo']);
    expect(await acciones(page, e.codigo)).toEqual(['Elegir nuevo turno', 'Cancelar y recibir mi dinero']);
    await pestana(page, 'Historial');
    await expect(tarjeta(page, d.codigo)).toBeVisible();
    expect(await acciones(page, d.codigo)).toEqual([]);
  });

  test('TC-6.1-03 La fecha límite de cancelación la calcula el servidor aunque el reloj del dispositivo vaya 3 h atrás', { tag: ['@TC-6.1-03', '@P2', '@seguridad'] }, async ({ page }) => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const c = await citaPagadaApi('ana@correo.com', t);
    // Reloj del navegador: 15/12/2026 07:00 en Bogotá (el servidor está a las 10:00)
    await page.clock.install({ time: new Date('2026-12-15T12:00:00Z') });
    await iniciarSesion(page, 'ana@correo.com');
    await page.goto('/mis-citas');
    await expect(tarjeta(page, c.codigo)).toContainText('Cancelación gratuita hasta el 17/12/2026 a las 09:00');
    const api = await apiQa('GET', `/citas/${c.citaId}`, undefined, await qa.sesionApi('ana@correo.com'));
    expect(api.body.cancelacion).toBe('Cancelación gratuita hasta el 17/12/2026 a las 09:00');
  });

  test('TC-6.1-04 Paciente sin citas: "Aún no tienes citas" y "Buscar una cita"', { tag: ['@TC-6.1-04', '@P2'] }, async ({ page }) => {
    await iniciarSesion(page, 'marta@correo.com');
    await page.goto('/mis-citas');
    await expect(page.getByText(T.sinCitas)).toBeVisible();
    await page.getByRole('link', { name: T.buscarCita }).click();
    await page.waitForURL(/\/buscar/);
  });

  test('TC-6.1-05 Expirada con cobro: "Devolución en curso … 4242" y luego "Devuelto"', { tag: ['@TC-6.1-05', '@P2'] }, async ({ page }) => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const tk = await qa.sesionApi('ana@correo.com');
    const r = await apiQa('POST', '/retenciones', { turnoId: t }, tk);
    const tok = (await (await fetch(`${process.env.SIMULADORES_URL ?? 'http://localhost:4100'}/pasarela/tokens`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ numero: '4242424242424242' }) })).json()).token;
    await pasarela.control({ sinRespuesta: true, reembolsoFalla: true });
    const p = await apiQa('POST', `/retenciones/${r.body.id}/pagos`, { token: tok }, tk);
    await pasarela.control({ sinRespuesta: false });
    expect(p.body.estado).toBe('En verificación');
    await sql(`UPDATE pago SET verificacion_desde = ('2026-12-15T10:00:00'::timestamp AT TIME ZONE 'America/Bogota') WHERE id = $1`, [p.body.id]);
    await qa.reloj('2026-12-15T10:40:00');
    const tx = (await pasarela.transacciones()).find((x) => x.referencia === `REF-${p.body.id}`);
    await pasarela.forzar(tx.id, { estado: 'APPROVED', webhook: true, marcaTiempo: await marcaSimulada() });
    await qa.procesar();
    await iniciarSesion(page, 'ana@correo.com');
    await page.goto('/mis-citas');
    const hist = await pestana(page, 'Historial');
    await expect(hist).toContainText('Devolución en curso: 85.000 COP a tu tarjeta terminada en 4242');
    await expect(hist).toContainText(T.pagoDevuelto);
    // El simulador confirma el reembolso en el reintento de la hora siguiente
    await pasarela.control({ reembolsoFalla: false });
    await qa.reloj('2026-12-15T11:40:30');
    await iniciarSesion(page, 'ana@correo.com');
    await page.goto('/mis-citas');
    const hist2 = await pestana(page, 'Historial');
    await expect(hist2).toContainText(T.devuelto);
    await expect(hist2).not.toContainText('Devolución en curso');
  });

  test('TC-6.1-06 Una retención vencida sin pago no aparece en ninguna pestaña, pero queda auditada', { tag: ['@TC-6.1-06', '@P2'] }, async ({ page }) => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const tk = await qa.sesionApi('ana@correo.com');
    const r = await apiQa('POST', '/retenciones', { turnoId: t }, tk);
    expect(r.status).toBe(201);
    await qa.reloj('2026-12-15T10:11:00');
    expect((await sql(`SELECT estado FROM retencion WHERE id = $1`, [r.body.id]))[0].estado).toBe('expirada');
    await iniciarSesion(page, 'ana@correo.com');
    await page.goto('/mis-citas');
    await expect(page.getByText(T.sinCitas)).toBeVisible();
    await expect(page.locator('[data-codigo]')).toHaveCount(0);
    expect((await sql(`SELECT count(*)::int n FROM auditoria WHERE entidad_id = $1`, [r.body.id]))[0].n).toBeGreaterThan(0);
  });

  test('TC-6.1-07 Pago en verificación: en Próximas hasta las 10:33:09 y en Historial desde las 10:33:10', { tag: ['@TC-6.1-07', '@P2', '@borde'] }, async ({ page }) => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    await qa.reloj('2026-12-15T10:03:00');
    const c = await (async () => {
      const tk = await qa.sesionApi('ana@correo.com');
      const r = await apiQa('POST', '/retenciones', { turnoId: t }, tk);
      const tok = (await (await fetch(`${process.env.SIMULADORES_URL ?? 'http://localhost:4100'}/pasarela/tokens`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ numero: '4111111111111111' }) })).json()).token;
      await pasarela.control({ sinRespuesta: true });
      const p = await apiQa('POST', `/retenciones/${r.body.id}/pagos`, { token: tok }, tk);
      await pasarela.control({ sinRespuesta: false });
      expect(p.body.estado).toBe('En verificación');
      return p.body.id as string;
    })();
    const [v] = await sql(`SELECT to_char(verificacion_desde AT TIME ZONE 'America/Bogota', 'HH24:MI:SS') h FROM pago WHERE id = $1`, [c]);
    expect(v.h).toBe('10:03:10');
    await qa.reloj('2026-12-15T10:33:09');
    await iniciarSesion(page, 'ana@correo.com');
    await page.goto('/mis-citas');
    await expect(await pestana(page, 'Próximas')).toContainText(T.pagoEnVerificacion);
    await qa.reloj('2026-12-15T10:33:10');
    await page.reload();
    await expect(await pestana(page, 'Próximas')).not.toContainText(T.pagoEnVerificacion);
    await expect(await pestana(page, 'Historial')).toContainText(T.verificandoPago);
  });

  test('TC-6.1-08 Historial de 20 en 20 y solo los últimos 24 meses', { tag: ['@TC-6.1-08', '@P2', '@borde'] }, async ({ page }) => {
    const codigos: string[] = [];
    for (let i = 0; i < 25; i++) {
      const d = new Date(Date.UTC(2025, 0, 6 + i * 14));
      codigos.push((await citaSql(`${d.toISOString().slice(0, 10)}T09:00`, 'Atendida')).codigo);
    }
    const vieja = await citaSql('2024-11-10T09:00', 'Atendida');
    await iniciarSesion(page, 'ana@correo.com');
    await page.goto('/mis-citas');
    const hist = await pestana(page, 'Historial');
    await expect(hist.locator('[data-codigo]')).toHaveCount(20);
    await expect(hist).toContainText('Página 1 de 2');
    await page.getByRole('button', { name: 'Página siguiente' }).click();
    await expect(hist).toContainText('Página 2 de 2');
    await expect(hist.locator('[data-codigo]')).toHaveCount(5);
    await expect(tarjeta(page, vieja.codigo)).toHaveCount(0);
  });
});
