import { test, expect, sql, qa, iniciarSesion } from '../../fixtures/entorno';
import { crearTurnos, marcaSimulada, pasarela, TARJETA } from '../../fixtures/reservas';
import { apiQa } from '../../fixtures/entorno';

test.describe('HU-6.4 Procesar reembolsos', { tag: ['@HU-6.4', '@inc2'] }, () => {
  test('TC-6.4-03 Tras un primer intento fallido, Mis citas muestra "Devolución en curso" con el monto', { tag: ['@TC-6.4-03', '@P2'] }, async ({ page }) => {
    // Éxito tardío sobre un turno bloqueado: el reembolso de 85.000 COP falla en su primer intento
    const [turno] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const tk = await qa.sesionApi('ana@correo.com');
    const ret = (await apiQa('POST', '/retenciones', { turnoId: turno }, tk)).body.id;
    await pasarela.control({ sinRespuesta: true });
    const tok = (await (await fetch(`${process.env.SIMULADORES_URL ?? 'http://localhost:4100'}/pasarela/tokens`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ numero: TARJETA.aprobada }) })).json() as any).token;
    expect((await apiQa('POST', `/retenciones/${ret}/pagos`, { token: tok }, tk)).body.estado).toBe('En verificación');
    await pasarela.control({ sinRespuesta: false, reembolsoFalla: true });
    await sql(`UPDATE turno SET estado = 'Bloqueado' WHERE id = $1`, [turno]);
    const tx = (await pasarela.transacciones()).at(-1);
    await pasarela.forzar(tx.id, { estado: 'APPROVED', webhook: true, marcaTiempo: await marcaSimulada() });
    await qa.procesar();
    // El worker puede tomar el trabajo a la vez que /qa/trabajos/procesar: se espera el primer intento
    await expect.poll(async () => (await sql(`SELECT intentos FROM reembolso`))[0]?.intentos, { timeout: 10_000 }).toBe(1);
    await iniciarSesion(page, 'ana@correo.com');
    await page.goto('/mis-citas');
    await page.getByRole('tab', { name: 'Historial' }).click();
    await expect(page.getByRole('tabpanel')).toContainText('Devolución en curso');
    await expect(page.getByRole('tabpanel')).toContainText('85.000 COP');
  });
});
