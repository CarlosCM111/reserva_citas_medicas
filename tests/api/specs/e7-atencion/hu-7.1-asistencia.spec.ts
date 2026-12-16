import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { T } from '@medireserva/mensajes';
import { catalogo, cerrarBd, citaPagada, crearTurnos, fijarReloj, get, post, reiniciar, sesion, sql } from '../../soporte/cliente';

const estado = async (id: string) => (await sql(`SELECT estado FROM cita WHERE id = $1`, [id]))[0].estado as string;
const reembolso = async (id: string) =>
  (await sql(`SELECT r.monto FROM reembolso r JOIN pago p ON p.id = r.pago_id WHERE p.cita_id = $1`, [id])).map((x) => x.monto);
const marcar = (tk: string, id: string, resultado: string, motivo?: string) => post(`/citas/${id}/asistencia`, { resultado, ...(motivo ? { motivo } : {}) }, { token: tk });
const cancelarClinica = (tk: string, id: string, motivo?: string) => post(`/citas/${id}/cancelar-clinica`, motivo ? { motivo } : {}, { token: tk });

describe('HU-7.1 Registrar asistencia o inasistencia @inc4', () => {
  let c: Awaited<ReturnType<typeof catalogo>>;
  /** Citas de Ana, Luis y Marta (85.000) con el Dr. Núñez en Sede Norte el 18/12/2026, creadas con el reloj del 15/12. */
  const citas = async (horas: string[], duracion = 20) => {
    const turnos = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', horas.map((h) => `2026-12-18T${h}`), duracion);
    const pacientes = ['ana@correo.com', 'luis@correo.com', 'marta@correo.com'];
    const r: string[] = [];
    for (const [i, t] of turnos.entries()) r.push((await citaPagada(await sesion(pacientes[i]), t)).citaId);
    return r;
  };
  /** Mueve el reloj y devuelve una sesión nueva del usuario dado. */
  const a = async (h: string, correo: string) => {
    await fijarReloj(h);
    return sesion(correo);
  };

  beforeEach(async () => {
    await reiniciar();
    await fijarReloj('2026-12-15T10:00:00');
    c = await catalogo();
  });
  afterAll(cerrarBd);

  it('TC-7.1-01 Marcar una cita como Atendida @P1', async () => {
    const [id] = await citas(['09:00']);
    const med = await a('2026-12-18T09:05:00', 'dr.nunez@clinica.com');
    const r = await marcar(med, id, 'Atendida');
    expect(r.status).toBe(200);
    expect(r.body.mensaje).toBe(T.asistenciaRegistrada);
    expect(await estado(id)).toBe('Atendida');
    const ana = await sesion('ana@correo.com');
    const h = await get('/mis-citas?pestana=historial', { token: ana });
    expect(JSON.stringify(h.body)).toContain('Atendida');
    const [aud] = await sql(`SELECT accion, antes, despues, rol FROM auditoria WHERE entidad_id = $1 AND accion = 'Registro de asistencia'`, [id]);
    expect(aud).toMatchObject({ rol: 'medico', antes: { estado: 'Confirmada' }, despues: { estado: 'Atendida' } });
  });

  it('TC-7.1-02 Rechazar la marca antes del inicio @P2', async () => {
    const [id] = await citas(['09:00']);
    const med = await a('2026-12-18T08:59:59', 'dr.nunez@clinica.com');
    const r = await marcar(med, id, 'Atendida');
    expect(r.status).toBe(409);
    expect(r.body.mensaje).toBe(T.citaNoComienza);
    expect(await estado(id)).toBe('Confirmada');
  });

  it('TC-7.1-03 Registrar en los bordes de la ventana de 72 h @P1 @borde', async () => {
    const [x, y, z] = await citas(['09:00', '10:00', '11:00']);
    let rec = await a('2026-12-18T09:00:00', 'rec.norte@clinica.com');
    expect((await marcar(rec, x, 'Atendida')).status).toBe(200);
    // Mismo instante relativo para las otras dos: 72 h exactas y 72 h + 1 min después de su inicio
    rec = await a('2026-12-21T10:00:00', 'rec.norte@clinica.com');
    expect((await marcar(rec, y, 'No asistió')).status).toBe(200);
    rec = await a('2026-12-21T11:01:00', 'rec.norte@clinica.com');
    const r = await marcar(rec, z, 'Atendida');
    expect(r.status).toBe(409);
    expect(r.body.mensaje).toBe(T.plazoAsistenciaVencido);
    expect(await estado(z)).toBe('Confirmada');
  });

  it('TC-7.1-04 Permitir al Administrador de sede registrar fuera de plazo con motivo @P2', async () => {
    const [id] = await citas(['09:00']);
    const adm = await a('2026-12-21T09:01:00', 'adm.norte@clinica.com');
    const sin = await marcar(adm, id, 'No asistió');
    expect(sin.status).toBe(400);
    expect(sin.body.mensaje).toBe(T.motivoObligatorio);
    const con = await marcar(adm, id, 'No asistió', 'Registro tardío por falla de red');
    expect(con.status).toBe(200);
    expect(await estado(id)).toBe('No asistió');
    const [aud] = await sql(`SELECT despues FROM auditoria WHERE entidad_id = $1 AND accion = 'Registro de asistencia'`, [id]);
    expect(aud.despues).toMatchObject({ estado: 'No asistió', fueraDePlazo: true, motivo: 'Registro tardío por falla de red' });
  });

  it('TC-7.1-05 Exigir motivo en una corrección @P2', async () => {
    const [id] = await citas(['09:00']);
    const med = await a('2026-12-18T09:30:00', 'dr.nunez@clinica.com');
    await marcar(med, id, 'No asistió');
    const sin = await marcar(med, id, 'Atendida');
    expect(sin.status).toBe(400);
    expect(sin.body.mensaje).toBe(T.motivoCorreccion);
    const con = await marcar(med, id, 'Atendida', 'Error de digitación');
    expect(con.status).toBe(200);
    expect(await estado(id)).toBe('Atendida');
    const [aud] = await sql(`SELECT antes, despues FROM auditoria WHERE entidad_id = $1 AND accion = 'Corrección de asistencia'`, [id]);
    expect(aud).toMatchObject({ antes: { estado: 'No asistió' }, despues: { estado: 'Atendida', motivo: 'Error de digitación' } });
  });

  it('TC-7.1-06 Rechazar la marca sobre una cita cancelada @P2', async () => {
    const [id] = await citas(['09:00']);
    const ana = await sesion('ana@correo.com');
    await post(`/citas/${id}/cancelar`, {}, { token: ana });
    const med = await a('2026-12-18T09:05:00', 'dr.nunez@clinica.com');
    const r = await marcar(med, id, 'Atendida');
    expect(r.status).toBe(409);
    expect(r.body.mensaje).toBe(T.asistenciaCitaNoActiva);
    expect(await estado(id)).toBe('Cancelada por paciente');
  });

  it('TC-7.1-07 Incluir en el reporte de las 00:30 las citas terminadas en las 24 h previas @P2', async () => {
    const t1 = await citas(['09:00', '23:40']);
    // La tercera cita se cruzaría con la de las 23:40 en la agenda del Dr. Núñez: la de Marta va con la Dra. Peña
    const [t3] = await crearTurnos('Peña', 'Sede Norte', 'Dermatología', ['2026-12-18T23:50'], 60);
    const id3 = (await citaPagada(await sesion('marta@correo.com'), t3)).citaId;
    const rec = await a('2026-12-19T00:30:00', 'rec.norte@clinica.com');
    const r19 = await get(`/reportes/sin-registrar?sedeId=${c.sede('Sede Norte')}&fecha=2026-12-19`, { token: rec });
    expect(r19.body.citas.map((x: any) => x.hora)).toEqual(['09:00', '23:40']);
    expect(r19.body.citas.map((x: any) => x.citaId)).toEqual(t1);
    const rec2 = await a('2026-12-20T00:30:00', 'rec.norte@clinica.com');
    const r20 = await get(`/reportes/sin-registrar?sedeId=${c.sede('Sede Norte')}&fecha=2026-12-20`, { token: rec2 });
    expect(r20.body.citas.map((x: any) => x.citaId)).toEqual([id3]);
    expect(r20.body.citas[0].hora).toBe('23:50');
  });

  it('TC-7.1-08 Cancelar por la clínica una cita iniciada dentro de 72 h @P1', async () => {
    const [x, y] = await citas(['09:00', '10:00']);
    let adm = await a('2026-12-18T09:10:00', 'adm.norte@clinica.com');
    expect((await cancelarClinica(adm, x, 'Emergencia del médico')).status).toBe(200);
    adm = await a('2026-12-21T10:00:00', 'adm.norte@clinica.com');
    expect((await cancelarClinica(adm, y, 'Emergencia del médico')).status).toBe(200);
    for (const id of [x, y]) {
      expect(await estado(id)).toBe('Cancelada por la clínica');
      expect(await reembolso(id)).toEqual([85000]);
      expect(await sql(`SELECT 1 FROM notificacion WHERE cita_id = $1 AND plantilla = 'cancelacion_clinica'`, [id])).not.toHaveLength(0);
    }
  });

  it('TC-7.1-09 Rechazar "Cancelar por la clínica" fuera de plazo o con asistencia @P2', async () => {
    const [x, y, z] = await citas(['09:00', '09:20', '09:40']);
    const med = await a('2026-12-18T10:00:00', 'dr.nunez@clinica.com');
    await marcar(med, y, 'No asistió');
    await marcar(med, z, 'Atendida');
    const adm = await a('2026-12-21T09:01:00', 'adm.norte@clinica.com');
    const r1 = await cancelarClinica(adm, x, 'Emergencia');
    expect(r1.status).toBe(409);
    expect(r1.body.mensaje).toBe(T.cancelarClinicaPlazo);
    for (const id of [y, z]) {
      const r = await cancelarClinica(adm, id, 'Emergencia');
      expect(r.status).toBe(409);
      expect(r.body.mensaje).toBe(T.cancelarClinicaAsistencia);
    }
    expect(await sql(`SELECT 1 FROM reembolso`)).toHaveLength(0);
  });

  it('TC-7.1-10 Exigir motivo y rol de Administrador de sede para cancelar por la clínica @P2 @seguridad', async () => {
    const [id] = await citas(['09:00']);
    const rec = await a('2026-12-18T09:10:00', 'rec.norte@clinica.com');
    expect((await cancelarClinica(rec, id, 'Emergencia')).status).toBe(403);
    const adm = await sesion('adm.norte@clinica.com');
    const r = await cancelarClinica(adm, id);
    expect(r.status).toBe(400);
    expect(r.body.mensaje).toBe(T.motivoObligatorio);
    expect(await estado(id)).toBe('Confirmada');
  });
});
