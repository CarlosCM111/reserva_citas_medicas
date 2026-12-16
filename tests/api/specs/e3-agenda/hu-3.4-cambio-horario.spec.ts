import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { T } from '@medireserva/mensajes';
import { catalogo, cerrarBd, citaPagada, get, put, reiniciar, sesion, sql } from '../../soporte/cliente';

let c: Awaited<ReturnType<typeof catalogo>>;
let med: string;
let ana: string;
let nunez: string;
const lunes = (inicio: string, fin: string) => [{ diaSemana: 1, inicio, fin }];
const plantilla = (duracion: number, vigenteDesde: string, franjas = lunes('08:00', '12:00'), extra: Record<string, unknown> = {}) =>
  put(`/agenda/${nunez}/plantilla`, { sedeId: c.sede('Sede Norte'), especialidadId: c.esp('Dermatología'), duracion, vigenteDesde, franjas, ...extra }, { token: med });
const version = async () => (await get(`/agenda/${nunez}/plantillas`, { token: med })).body[0].version;
const turnosDel = async (fecha: string) => (await get(`/agenda/${nunez}/turnos?desde=${fecha}&hasta=${fecha}`, { token: med })).body as { id: string; hora: string; estado: string }[];
const libres = async (fecha: string) => (await turnosDel(fecha)).filter((t) => t.estado === 'Libre').map((t) => t.hora);
/** Cita de Ana en el turno de la hora dada. */
const citaEn = async (fecha: string, hora: string) => {
  const t = (await turnosDel(fecha)).find((x) => x.hora === hora)!;
  return citaPagada(ana, t.id);
};
const estado = async (id: string) => (await sql(`SELECT estado FROM cita WHERE id = $1`, [id]))[0].estado;

describe('HU-3.4 Cambiar el horario con citas existentes @inc4', () => {
  beforeEach(async () => {
    await reiniciar();
    c = await catalogo();
    nunez = c.medico('Núñez');
    med = await sesion('dr.nunez@clinica.com');
    ana = await sesion('ana@correo.com');
    expect((await plantilla(20, '2026-12-21')).status).toBe(200);
  });
  afterAll(cerrarBd);

  it('TC-3.4-01 Cambiar la duración de 20 a 30 min conservando una cita existente @P1', async () => {
    const x = await citaEn('2026-12-28', '08:20');
    const r = await plantilla(30, '2026-12-28', lunes('08:00', '12:00'), { version: await version() });
    expect(r.status).toBe(200);
    expect(await estado(x.citaId)).toBe('Confirmada');
    const dia = await turnosDel('2026-12-28');
    expect(dia.find((t) => t.hora === '08:20')?.estado).toBe('Ocupado');
    expect(await libres('2026-12-28')).toEqual(['09:00', '09:30', '10:00', '10:30', '11:00', '11:30']);
  });

  it('TC-3.4-02 Aplicar la nueva plantilla solo desde su vigencia @P1', async () => {
    await plantilla(30, '2026-12-28', lunes('08:00', '12:00'), { version: await version() });
    const antes = await libres('2026-12-21');
    expect(antes).toHaveLength(12);
    expect(antes.slice(0, 3)).toEqual(['08:00', '08:20', '08:40']);
    const despues = await libres('2026-12-28');
    expect(despues).toHaveLength(8);
    expect(despues.slice(0, 3)).toEqual(['08:00', '08:30', '09:00']);
  });

  it('TC-3.4-03 Listar la cita fuera del rango y mantenerla como excepción @P1', async () => {
    const x = await citaEn('2027-01-04', '11:40');
    const v = await version();
    const r = await plantilla(20, '2026-12-28', lunes('08:00', '11:00'), { version: v });
    expect(r.status).toBe(409);
    expect(r.body.codigo).toBe('FUERA_DE_HORARIO');
    expect(r.body.mensaje).toBe(T.fueraDeHorario(['04/01/2027 11:40']));
    expect(r.body.mensaje).toBe('1 cita queda fuera del nuevo horario: 04/01/2027 11:40');
    const k = await plantilla(20, '2026-12-28', lunes('08:00', '11:00'), { version: v, fueraDeHorario: 'mantener' });
    expect(k.status).toBe(200);
    expect(await estado(x.citaId)).toBe('Confirmada');
    expect((await libres('2027-01-04')).filter((h) => h >= '11:00')).toEqual([]);
    expect((await turnosDel('2027-01-04')).find((t) => t.hora === '11:40')?.estado).toBe('Ocupado');
  });

  it('TC-3.4-04 Bloquear y notificar la cita fuera del rango @P1', async () => {
    const x = await citaEn('2027-01-04', '11:40');
    const k = await plantilla(20, '2026-12-28', lunes('08:00', '11:00'), { version: await version(), fueraDeHorario: 'bloquear' });
    expect(k.status).toBe(200);
    const [f] = await sql(
      `SELECT estado, to_char(plazo_respuesta AT TIME ZONE 'America/Bogota', 'DD/MM/YYYY HH24:MI') AS plazo FROM cita WHERE id = $1`,
      [x.citaId],
    );
    expect(f).toEqual({ estado: 'Reprogramación requerida', plazo: '18/12/2026 10:00' });
    expect(await sql(`SELECT 1 FROM notificacion WHERE cita_id = $1 AND plantilla = 'cita_afectada'`, [x.citaId])).not.toHaveLength(0);
    expect((await sql(`SELECT motivo FROM bloqueo`))[0].motivo).toBe(T.motivoCambioHorario);
  });
});
