import { T } from '@medireserva/mensajes';
import { test, expect, sql, qa, revisarAxe, apiQa } from '../../fixtures/entorno';
import { buscar, crearMedico, crearTurnos } from '../../fixtures/reservas';

test.describe('HU-4.1 Buscar turnos disponibles', { tag: ['@HU-4.1', '@inc2'] }, () => {
  test('TC-4.1-01 Visitante busca Dermatología: 7 días, todas las sedes y "Hora de Bogotá"', { tag: ['@TC-4.1-01', '@P1'] }, async ({ page }) => {
    await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-16T09:00', '2026-12-21T09:00', '2026-12-22T09:00']);
    await crearTurnos('Álvarez', 'Sede Sur', 'Dermatología', ['2026-12-17T08:00']);
    await buscar(page);
    const res = page.getByRole('region', { name: 'Resultados' });
    await expect(res.getByText('Hora de Bogotá')).toBeVisible();
    await expect(res.getByRole('heading', { level: 2 })).toHaveText(['Dr. Andrés Núñez · Sede Norte', 'Dr. Álvarez · Sede Sur']);
    // El 22/12 queda fuera del rango por defecto (15 al 21/12)
    await expect(res.getByText(/22\/12\/2026/)).toHaveCount(0);
    await expect(res.getByRole('button', { name: '09:00 Disponible' }).first()).toBeVisible();
    await revisarAxe(page);
  });

  test('TC-4.1-03 Antelación mínima: 10:55 oculto y 11:00 visible', { tag: ['@TC-4.1-03', '@P1'] }, async ({ page }) => {
    await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-15T10:55'], 10);
    await crearTurnos('Peña', 'Sede Norte', 'Dermatología', ['2026-12-15T11:00'], 10);
    await buscar(page);
    const res = page.getByRole('region', { name: 'Resultados' });
    await expect(res.getByRole('button', { name: '11:00 Disponible' })).toBeVisible();
    await expect(res.getByRole('button', { name: '10:55 Disponible' })).toHaveCount(0);
  });

  test('TC-4.1-04 El último día reservable es el 13/02/2027', { tag: ['@TC-4.1-04', '@P2'] }, async ({ page }) => {
    await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2027-02-13T23:00', '2027-02-14T00:00']);
    await buscar(page, { desde: '2027-02-01', hasta: '2027-02-13' });
    await expect(page.getByRole('button', { name: '23:00 Disponible' })).toBeVisible();
    const [e] = await sql(`SELECT id FROM especialidad WHERE nombre = 'Dermatología'`);
    const r = await apiQa('GET', `/busqueda?especialidadId=${e.id}&desde=2027-02-01&hasta=2027-02-14`);
    expect(JSON.stringify(r.body)).not.toContain('14/02/2027 00:00');
    expect(r.body.hasta).toBe('2027-02-13');
  });

  test('TC-4.1-10 Sin turnos en la semana: sugerencia del próximo disponible', { tag: ['@TC-4.1-10', '@P2'] }, async ({ page }) => {
    await sql(`INSERT INTO especialidad (id, nombre) VALUES (gen_random_uuid(), 'Cardiología')`);
    await crearTurnos('Álvarez', 'Sede Sur', 'Cardiología', ['2027-01-05T08:00']);
    await buscar(page, { especialidad: 'Cardiología', sede: 'Sede Sur' });
    const vacio = page.getByRole('region', { name: 'Resultados' }).getByRole('status');
    await expect(vacio).toContainText('05/01/2027');
    await vacio.getByRole('button', { name: 'Ir a esa fecha' }).click();
    await expect(page.getByRole('button', { name: '08:00 Disponible' })).toBeVisible();
    await expect(page.getByLabel('Desde')).toHaveValue('2027-01-05');
  });

  test('TC-4.1-12 Servicio caído: "No pudimos cargar los turnos" y Reintentar', { tag: ['@TC-4.1-12', '@P1'] }, async ({ page }) => {
    await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-16T09:00']);
    await apiQa('POST', '/qa/busqueda-caida', { caida: true });
    await buscar(page);
    await expect(page.locator('.aviso[role=alert]').filter({ hasText: 'No pudimos cargar' })).toContainText('No pudimos cargar los turnos. Inténtalo de nuevo');
    await expect(page.getByText(/no hay turnos/i)).toHaveCount(0);
    await apiQa('POST', '/qa/busqueda-caida', { caida: false });
    await page.getByRole('button', { name: 'Reintentar' }).click();
    await expect(page.getByRole('button', { name: '09:00 Disponible' })).toBeVisible();
  });

  test('TC-4.1-13 Cadenas maliciosas en el nombre se muestran escapadas', { tag: ['@TC-4.1-13', '@P1', '@seguridad'] }, async ({ page }) => {
    let dialogo = false;
    page.on('dialog', async (d) => {
      dialogo = true;
      await d.dismiss();
    });
    for (const cadena of ['<script>alert(1)</script>', "' OR 1=1 --"]) {
      await buscar(page, { medico: cadena });
      await expect(page.getByRole('region', { name: 'Resultados' })).toBeVisible();
      await expect(page.getByRole('region', { name: 'Resultados' }).getByRole('heading', { level: 2 })).toHaveCount(0);
    }
    expect(dialogo).toBe(false);
  });

  test('TC-4.1-14 Paginación de 20 entradas por página', { tag: ['@TC-4.1-14', '@P2'] }, async ({ page }) => {
    for (let i = 1; i <= 21; i++) {
      const n = `Dr. Paginado ${String(i).padStart(2, '0')}`;
      await crearMedico(n, 'Sede Norte', 'Dermatología');
      await crearTurnos(n, 'Sede Norte', 'Dermatología', [`2026-12-16T${String(7 + Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15).padStart(2, '0')}`], 15);
    }
    await buscar(page);
    const titulos = page.getByRole('region', { name: 'Resultados' }).getByRole('heading', { level: 2 });
    await expect(titulos).toHaveCount(20);
    await page.getByRole('button', { name: 'Página siguiente' }).click();
    await expect(titulos).toHaveCount(1);
    await expect(page.getByText('Página 2 de 2')).toBeVisible();
  });

  test('TC-4.1-17 Página 2 de la foto antes de 5 min; después se recalcula', { tag: ['@TC-4.1-17', '@P2'] }, async ({ page }) => {
    for (let i = 1; i <= 25; i++) {
      const n = `Dr. Foto ${String(i).padStart(2, '0')}`;
      await crearMedico(n, 'Sede Norte', 'Dermatología');
      await crearTurnos(n, 'Sede Norte', 'Dermatología', [`2026-12-16T${String(7 + Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15).padStart(2, '0')}`], 15);
    }
    await buscar(page);
    await expect(page.getByText('Página 1 de 2')).toBeVisible();
    await qa.reloj('2026-12-15T10:04:59');
    await page.getByRole('button', { name: 'Página siguiente' }).click();
    await expect(page.getByText('Página 2 de 2')).toBeVisible();
    await page.getByRole('button', { name: 'Página anterior' }).click();
    await expect(page.getByText('Página 1 de 2')).toBeVisible();
    await qa.reloj('2026-12-15T10:05:01');
    await page.getByRole('button', { name: 'Página siguiente' }).click();
    await expect(page.getByText(T.resultadosActualizados)).toBeVisible();
    await expect(page.getByText('Página 1 de 2')).toBeVisible();
  });
});
