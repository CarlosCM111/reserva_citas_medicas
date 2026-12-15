import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { T } from '@medireserva/mensajes';
import { auditoria, catalogo, cerrarBd, get, put, reiniciar, sesion, sql } from '../../soporte/cliente';

let c: Awaited<ReturnType<typeof catalogo>>;
let med: string;
let nunez: string;
const plantilla = (sede: string, esp: string, franjas: { diaSemana: number; inicio: string; fin: string }[], duracion = 20, extra: Record<string, unknown> = {}) =>
  put(`/agenda/${nunez}/plantilla`, { sedeId: c.sede(sede), especialidadId: c.esp(esp), duracion, vigenteDesde: '2026-12-21', franjas, ...extra }, { token: med });
const lunes = (inicio: string, fin: string) => [{ diaSemana: 1, inicio, fin }];

describe('HU-3.1 Plantilla de horario y generación de turnos @inc1', () => {
  beforeEach(async () => {
    await reiniciar();
    c = await catalogo();
    nunez = c.medico('Núñez');
    med = await sesion('dr.nunez@clinica.com');
  });
  afterAll(cerrarBd);

  it('TC-3.1-02 Validar la duración en los bordes de 10 y 120 min @P2', async () => {
    for (const d of [5, 125]) {
      const r = await plantilla('Sede Norte', 'Dermatología', lunes('08:00', '12:00'), d);
      expect(r.status, String(d)).toBe(400);
      expect(r.body.mensaje).toBe(T.duracionRango);
    }
    const a = await plantilla('Sede Norte', 'Dermatología', lunes('08:00', '12:00'), 10);
    expect(a.status).toBe(200);
    expect(a.body.mensaje).toBe('Horario guardado. Se generarán 24 turnos (08:00 a 11:50)');
    const v = (await get(`/agenda/${nunez}/plantillas`, { token: med })).body[0].version;
    const b = await plantilla('Sede Norte', 'Dermatología', lunes('08:00', '12:00'), 120, { version: v });
    expect(b.status).toBe(200);
    expect(b.body.mensaje).toBe('Horario guardado. Se generarán 2 turnos (08:00 a 10:00)');
  });

  it('TC-3.1-03 Rechazar duraciones que no son múltiplo de 5 @P2 @manual-api', async () => {
    const r = await plantilla('Sede Norte', 'Dermatología', lunes('08:00', '12:00'), 22);
    expect(r.status).toBe(400);
    expect(r.body.mensaje).toBe(T.duracionMultiplo);
  });

  it('TC-3.1-04 Rechazar rango vacío o invertido y horas no múltiplo de 5 @P2 @manual-api', async () => {
    for (const [i, f] of [['08:00', '08:00'], ['12:00', '08:00']]) {
      const r = await plantilla('Sede Norte', 'Dermatología', lunes(i, f));
      expect(r.status).toBe(400);
      expect(r.body.mensaje).toBe(T.finPosterior);
    }
    const r = await plantilla('Sede Norte', 'Dermatología', lunes('08:03', '12:00'));
    expect(r.status).toBe(400);
    expect(r.body.mensaje).toBe('Las horas deben ser múltiplos de 5 minutos');
  });

  it('TC-3.1-05 Generar solo turnos completos @P2', async () => {
    const r = await plantilla('Sede Norte', 'Dermatología', lunes('08:00', '08:25'));
    expect(r.status).toBe(200);
    expect(r.body.mensaje).toBe('Horario guardado. Se generará 1 turno (08:00)');
    const t = (await get(`/agenda/${nunez}/turnos?desde=2026-12-21&hasta=2026-12-21`, { token: med })).body;
    expect(t.map((x: { hora: string }) => x.hora)).toEqual(['08:00']);
  });

  it('TC-3.1-06 Rechazar el cruce del médico entre sedes @P2 @manual-api', async () => {
    expect((await plantilla('Sede Norte', 'Dermatología', lunes('08:00', '12:00'))).status).toBe(200);
    const r = await plantilla('Sede Sur', 'Dermatología', lunes('10:00', '14:00'));
    expect(r.status).toBe(409);
    expect(r.body.mensaje).toBe('Este horario se cruza con Sede Norte (lunes 10:00 a 12:00)');
  });

  it('TC-3.1-07 Aceptar horarios contiguos en sedes distintas @P2', async () => {
    expect((await plantilla('Sede Norte', 'Dermatología', lunes('08:00', '12:00'))).status).toBe(200);
    const r = await plantilla('Sede Sur', 'Dermatología', lunes('12:00', '16:00'));
    expect(r.status).toBe(200);
    expect(r.body.mensaje).toMatch(/^Horario guardado/);
  });

  it('TC-3.1-08 Rechazar el cruce dentro de la misma sede @P2 @manual-api', async () => {
    expect((await plantilla('Sede Norte', 'Dermatología', lunes('08:00', '12:00'))).status).toBe(200);
    const r = await plantilla('Sede Norte', 'Medicina general', lunes('11:00', '13:00'));
    expect(r.status).toBe(409);
    expect(r.body.mensaje).toBe('Este horario se cruza con Sede Norte (lunes 11:00 a 12:00)');
  });

  it('TC-3.1-09 Rechazar el guardado sobre una versión vieja de la plantilla (parte API) @P2', async () => {
    const laura = await sesion('laura@clinica.com');
    expect((await plantilla('Sede Norte', 'Dermatología', lunes('08:00', '12:00'))).status).toBe(200);
    const v = (await get(`/agenda/${nunez}/plantillas`, { token: med })).body[0].version;
    const adm = await put(`/agenda/${nunez}/plantilla`, { sedeId: c.sede('Sede Norte'), especialidadId: c.esp('Dermatología'), duracion: 20, vigenteDesde: '2026-12-21', franjas: lunes('08:00', '13:00'), version: v }, { token: laura });
    expect(adm.status).toBe(200);
    const r = await plantilla('Sede Norte', 'Dermatología', lunes('08:00', '11:00'), 20, { version: v });
    expect(r.status).toBe(409);
    expect(r.body.mensaje).toBe(T.agendaModificada);
    expect((await get(`/agenda/${nunez}/plantillas`, { token: med })).body[0].version).toBe(v + 1);
  });

  it('TC-3.1-10 Responder 403 al editar la agenda de otro médico @P2 @manual-api', async () => {
    const ortiz = c.medico('Ortiz');
    const r = await put(`/agenda/${ortiz}/plantilla`, { sedeId: c.sede('Sede Norte'), especialidadId: c.esp('Dermatología'), duracion: 20, franjas: lunes('08:00', '12:00') }, { token: med });
    expect(r.status).toBe(403);
    expect(await sql(`SELECT 1 FROM plantilla_horario WHERE medico_id = $1`, [ortiz])).toHaveLength(0);
    expect((await auditoria(`resultado = 'Denegado' AND entidad_id = $1`, [ortiz])).length).toBe(1);
  });

  it('TC-3.1-01 Generar 12 turnos por lunes y el horizonte de 60 días (parte API) @P2', async () => {
    const t0 = Date.now();
    const r = await plantilla('Sede Norte', 'Dermatología', lunes('08:00', '12:00'));
    expect(r.status).toBe(200);
    const t = (await get(`/agenda/${nunez}/turnos?desde=2026-12-21&hasta=2027-03-31`, { token: med })).body as { fecha: string; hora: string }[];
    expect(Date.now() - t0).toBeLessThanOrEqual(5000);
    const primer = t.filter((x) => x.fecha === '21/12/2026');
    expect(primer.map((x) => x.hora)).toEqual(['08:00', '08:20', '08:40', '09:00', '09:20', '09:40', '10:00', '10:20', '10:40', '11:00', '11:20', '11:40']);
    const ultimo = t.at(-1)!;
    expect(ultimo.fecha).toBe('08/02/2027');
    expect(t.filter((x) => x.fecha === '08/02/2027')).toHaveLength(12);
  });
});
