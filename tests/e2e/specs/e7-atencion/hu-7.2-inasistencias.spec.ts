import { test, expect, sql, qa, iniciarSesion } from '../../fixtures/entorno';
import { buscar, crearTurnos } from '../../fixtures/reservas';

/** Cita de Ana creada en la BD con el estado dado (fechas pasadas para las inasistencias previas). */
async function citaAna(inicio: string, estado: string, codigo: string): Promise<string> {
  const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', [inicio]);
  await sql(`UPDATE turno SET estado = 'Ocupado' WHERE id = $1`, [t]);
  const [c] = await sql(
    `INSERT INTO cita (id, codigo, turno_id, paciente_id, estado, monto, creada_en, actualizada_en)
     VALUES (gen_random_uuid(), $1, $2, (SELECT id FROM usuario WHERE correo = 'ana@correo.com'), $3, 85000, now(), now()) RETURNING id`,
    [codigo, t, estado],
  );
  return c.id;
}

test.describe('HU-7.2 Política de inasistencias', { tag: ['@HU-7.2', '@inc5'] }, () => {
  test('TC-7.2-01 Suspender con la 3.ª inasistencia y fijar el fin inclusive', { tag: ['@TC-7.2-01', '@P2', '@E2E'] }, async ({ page }) => {
    await citaAna('2026-09-01T09:00', 'No asistió', 'MR-2026-900001');
    await citaAna('2026-10-15T09:00', 'No asistió', 'MR-2026-900002');
    await citaAna('2026-12-11T09:00', 'Confirmada', 'MR-2026-900003');
    // El médico registra la inasistencia en su agenda del día
    await qa.reloj('2026-12-11T09:30:00');
    await iniciarSesion(page, 'dr.nunez@clinica.com');
    await page.goto('/agenda');
    await page.locator('[aria-label="Asistencia de las 09:00"]').getByRole('button', { name: 'No asistió' }).click();
    await expect(page.getByRole('status')).toBeVisible();
    // Ana ve su suspensión y no puede reservar
    await qa.reloj('2026-12-15T10:00:00');
    const [libre] = await crearTurnos('Peña', 'Sede Norte', 'Dermatología', ['2026-12-17T10:00']);
    await iniciarSesion(page, 'ana@correo.com');
    await page.goto('/cuenta');
    await expect(page.getByTestId('estado-cuenta')).toHaveText('Suspendida hasta el 10/01/2027');
    await buscar(page, { especialidad: 'Dermatología', sede: 'Sede Norte' });
    await page.getByRole('button', { name: '10:00 Disponible' }).first().click();
    await expect(page.getByText('10/01/2027').first()).toBeVisible();
    expect((await sql(`SELECT estado FROM turno WHERE id = $1`, [libre]))[0].estado).toBe('Libre');
    // La administración la ve en el listado de suspensiones
    await iniciarSesion(page, 'laura@clinica.com');
    await page.goto('/admin/suspensiones');
    await expect(page.getByRole('row').filter({ hasText: 'ana@correo.com' })).toContainText('10/01/2027');
  });
});
