import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { RESULTADO } from '@medireserva/mensajes';
import { api, auditoria, cerrarBd, del, get, idUsuario, ipNueva, put, reiniciar, sesion, sql } from '../../soporte/cliente';

const APP_URL = process.env.DATABASE_URL_APP ?? 'postgres://medireserva_app:app@localhost:5432/medireserva';

describe('HU-9.1 Auditoría @inc1', () => {
  beforeEach(reiniciar);
  afterAll(cerrarBd);

  it('TC-9.1-02 Auditar un cambio de parámetros rechazado con valores propuestos @P3 @manual-api', async () => {
    const laura = await sesion('laura@clinica.com');
    await put('/parametros', { version: 12, cambios: { 'PAR-04': 0, 'PAR-01': 20 } }, { token: laura });
    const [ev] = await auditoria(`accion = 'Cambio de parámetros'`);
    expect(ev.resultado).toBe(RESULTADO.rechazado);
    expect(ev.despues).toEqual({ 'PAR-04': 0, 'PAR-01': 20 });
    expect(ev.detalle.reglas).toEqual(['V-01', 'V-05']);
  });

  it('TC-9.1-03 Auditar las lecturas de datos de pacientes por personal interno (parte API) @P3 @manual-api', async () => {
    const rec = await sesion('rec.norte@clinica.com');
    const ana = await idUsuario('ana@correo.com');
    expect((await get(`/pacientes/${ana}/contacto`, { token: rec })).status).toBe(200);
    const [ev] = await auditoria(`accion = 'Lectura de datos de paciente' AND entidad_id = $1`, [ana]);
    expect(ev).toMatchObject({ rol: 'recepcionista', resultado: RESULTADO.exito, usuario_id: await idUsuario('rec.norte@clinica.com') });
    expect(ev.hora_sede).toMatch(/^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}:\d{2}$/);
  });

  it('TC-9.1-04 Auditar los accesos denegados (recurso de otro paciente) @P3 @manual-api', async () => {
    const luis = await sesion('luis@correo.com');
    const ana = await idUsuario('ana@correo.com');
    const r = await get(`/pacientes/${ana}/contacto`, { token: luis });
    expect(r.status).toBe(403);
    const ev = await auditoria(`resultado = 'Denegado' AND usuario_id = $1`, [await idUsuario('luis@correo.com')]);
    expect(ev).toHaveLength(1);
  });

  it('TC-9.1-05 Impedir editar o borrar eventos de auditoría @P3 @manual-api', async () => {
    const laura = await sesion('laura@clinica.com');
    const [uno] = await sql(`SELECT id FROM auditoria ORDER BY utc LIMIT 1`);
    expect((await put(`/auditoria/${uno.id}`, { accion: 'x' }, { token: laura })).status).toBe(405);
    expect((await del(`/auditoria/${uno.id}`, { token: laura })).status).toBe(405);
    expect((await auditoria(`accion LIKE 'Intento de % sobre auditoría'`)).length).toBe(2);
    const app = new pg.Client({ connectionString: APP_URL });
    await app.connect();
    try {
      await expect(app.query(`UPDATE auditoria SET accion = 'x' WHERE id = $1`, [uno.id])).rejects.toThrow(/permission denied|permiso denegado/);
      await expect(app.query(`DELETE FROM auditoria WHERE id = $1`, [uno.id])).rejects.toThrow(/permission denied|permiso denegado/);
    } finally {
      await app.end();
    }
  });

  it('TC-9.1-07 Configurar la retención de 5 años @P3', async () => {
    // Evento sembrado hace 4 años y 11 meses respecto del reloj (15/12/2026)
    await sql(
      `INSERT INTO auditoria (id, utc, hora_sede, accion, resultado) VALUES (gen_random_uuid(), '2022-01-20T15:00:00Z', '20/01/2022 10:00:00', 'Evento sembrado TC-9.1-07', 'Éxito')`,
    );
    const purgadas = await sql(`SELECT purgar_auditoria('2026-12-15T15:00:00Z'::timestamptz) AS n`);
    expect(await sql(`SELECT 1 FROM auditoria WHERE accion = 'Evento sembrado TC-9.1-07'`)).toHaveLength(1);
    // La política: se borran solo meses completos con más de 5 años (antes de 2021-12)
    const antiguas = await sql(`SELECT c.relname FROM pg_class c WHERE c.relname ~ '^auditoria_20(20|21)_' ORDER BY 1`);
    expect(antiguas.every((r) => r.relname >= 'auditoria_2021_12')).toBe(true);
    expect(purgadas[0].n).toBeGreaterThanOrEqual(0);
  });

  it('TC-9.1-01 Auditar acciones del incremento 1 con todos los campos (parcial: las de citas y pagos en el incremento 2) @P3 @manual-api', async () => {
    const laura = await sesion('laura@clinica.com', { ip: '181.60.0.1' });
    await sesion('ana@correo.com', { ip: '181.60.0.2' });
    await put('/parametros', { version: 12, cambios: { 'PAR-01': 15 } }, { token: laura, ip: '181.60.0.1' });
    const ev = await auditoria(`accion IN ('Inicio de sesión', 'Cambio de parámetros') AND resultado = 'Éxito'`);
    expect(ev.length).toBeGreaterThanOrEqual(3);
    for (const e of ev) {
      expect(e.utc).toBeInstanceOf(Date);
      expect(e.hora_sede).toBeTruthy();
      expect(e.usuario_id).toBeTruthy();
      expect(e.rol).toBeTruthy();
      expect(e.ip).toMatch(/^181\.60\.0\.[12]$/);
    }
    const cambio = ev.find((e) => e.accion === 'Cambio de parámetros')!;
    expect(cambio.antes).toBeTruthy();
    expect(cambio.despues).toBeTruthy();
    void api;
    void ipNueva;
  });
});
