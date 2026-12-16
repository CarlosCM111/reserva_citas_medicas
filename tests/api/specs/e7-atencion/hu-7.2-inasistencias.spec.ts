import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { T } from '@medireserva/mensajes';
import { cambiarParametros, cerrarBd, crearTurnos, del, fijarReloj, get, post, reiniciar, retener, sesion, sql } from '../../soporte/cliente';

let n = 0;
/** Cita de Ana creada directamente en la BD (fechas pasadas), con el estado indicado. Cada una a una hora distinta. */
async function cita(fecha: string, estado = 'Confirmada', hora = '09:00'): Promise<string> {
  const k = ++n;
  const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', [`${fecha}T${hora}`]);
  await sql(`UPDATE turno SET estado = 'Ocupado' WHERE id = $1`, [t]);
  const [c] = await sql(
    `INSERT INTO cita (id, codigo, turno_id, paciente_id, estado, monto, creada_en, actualizada_en)
     VALUES (gen_random_uuid(), $1, $2, (SELECT id FROM usuario WHERE correo = 'ana@correo.com'), $3, 85000, now(), now()) RETURNING id`,
    [`MR-2026-9${String(k).padStart(5, "0")}`, t, estado],
  );
  return c.id;
}
const inasistencias = (...fechas: string[]) => Promise.all(fechas.map((f) => cita(f, 'No asistió')));
const marcar = (tk: string, id: string, resultado: string, motivo?: string) => post(`/citas/${id}/asistencia`, { resultado, ...(motivo ? { motivo } : {}) }, { token: tk });
const suspension = async () =>
  (await sql(`SELECT to_char(hasta, 'DD/MM/YYYY') AS hasta, levantada_en FROM suspension WHERE usuario_id = (SELECT id FROM usuario WHERE correo = 'ana@correo.com') ORDER BY creado_en DESC`))[0];
const avisos = async () => (await sql(`SELECT texto FROM notificacion WHERE plantilla = 'suspension' AND canal = 'correo' ORDER BY programada_para, id`)).map((x) => x.texto as string);
/** Mueve el reloj y entra como el usuario dado. */
const como = async (h: string, correo: string) => {
  await fijarReloj(h);
  return sesion(correo);
};

describe('HU-7.2 Política de inasistencias @inc5', () => {
  beforeEach(async () => {
    await reiniciar();
    await fijarReloj('2026-12-15T10:00:00');
  });
  afterAll(cerrarBd);

  /** Ana queda suspendida hasta el 10/01/2027 con la 3.ª inasistencia (11/12/2026), marcada por el médico. */
  async function suspenderAna() {
    await inasistencias('2026-09-01', '2026-10-15');
    const tercera = await cita('2026-12-11');
    const med = await como('2026-12-11T09:30:00', 'dr.nunez@clinica.com');
    expect((await marcar(med, tercera, 'No asistió')).status).toBe(200);
    return { tercera, med };
  }

  it('TC-7.2-01 Suspender con la 3.ª inasistencia y fijar el fin inclusive @P2', async () => {
    const futura = await cita('2026-12-22', 'Confirmada', '10:00');
    await suspenderAna();
    expect(await suspension()).toMatchObject({ hasta: '10/01/2027', levantada_en: null });
    const ana = await sesion('ana@correo.com');
    expect((await get('/yo', { token: ana })).body.estadoCuenta).toBe('Suspendida hasta el 10/01/2027');
    expect((await avisos())[0]).toContain(T.suspensionAviso('10/01/2027'));
    expect((await sql(`SELECT estado FROM cita WHERE id = $1`, [futura]))[0].estado).toBe('Confirmada');
    const [t] = await crearTurnos('Peña', 'Sede Norte', 'Dermatología', ['2026-12-28T09:00']);
    const r = await retener(ana, t);
    expect(r.status).toBe(409);
    expect(r.body.mensaje).toBe(T.suspendida('10/01/2027'));
    // El 10/01 sigue suspendida; desde el 11/01 a las 00:00 puede reservar
    const [t2] = await crearTurnos('Peña', 'Sede Norte', 'Dermatología', ['2027-01-20T09:00']);
    expect((await retener(await como('2027-01-10T23:59:00', 'ana@correo.com'), t2)).status).toBe(409);
    expect((await retener(await como('2027-01-11T00:00:00', 'ana@correo.com'), t2)).status).toBe(201);
  });

  it('TC-7.2-02 No suspender si una inasistencia queda fuera de 180 días @P2', async () => {
    await inasistencias('2026-05-01', '2026-10-15');
    const tercera = await cita('2026-12-11');
    const med = await como('2026-12-11T09:30:00', 'dr.nunez@clinica.com');
    await marcar(med, tercera, 'No asistió');
    expect(await suspension()).toBeUndefined();
  });

  it('TC-7.2-03 Contar el borde de la ventana de 180 días @P2 @borde', async () => {
    await inasistencias('2026-06-14', '2026-10-15');
    let tercera = await cita('2026-12-11');
    let med = await como('2026-12-11T09:30:00', 'dr.nunez@clinica.com');
    await marcar(med, tercera, 'No asistió');
    expect((await suspension())?.hasta).toBe('10/01/2027');
    await reiniciar();
    await fijarReloj('2026-12-15T10:00:00');
    await inasistencias('2026-06-13', '2026-10-15');
    tercera = await cita('2026-12-11');
    med = await como('2026-12-11T09:30:00', 'dr.nunez@clinica.com');
    await marcar(med, tercera, 'No asistió');
    expect(await suspension()).toBeUndefined();
  });

  it('TC-7.2-04 Contar por fecha de la cita una inasistencia registrada después @P2', async () => {
    await inasistencias('2026-09-01', '2026-10-15');
    const tercera = await cita('2026-12-11');
    const rec = await como('2026-12-14T08:00:00', 'rec.norte@clinica.com');
    expect((await marcar(rec, tercera, 'No asistió')).status).toBe(200);
    expect((await suspension()).hasta).toBe('10/01/2027');
  });

  it('TC-7.2-05 Levantar la suspensión al corregir a Atendida @P2', async () => {
    const { tercera, med } = await suspenderAna();
    const r = await marcar(med, tercera, 'Atendida', 'Asistió, error de registro');
    expect(r.status).toBe(200);
    expect((await suspension()).levantada_en).not.toBeNull();
    expect((await avisos()).some((t) => t.includes(T.suspensionLevantada))).toBe(true);
    const [t] = await crearTurnos('Peña', 'Sede Norte', 'Dermatología', ['2026-12-28T09:00']);
    expect((await retener(await sesion('ana@correo.com'), t)).status).toBe(201);
  });

  it('TC-7.2-06 No aplicar una suspensión que ya habría terminado @P2', async () => {
    await inasistencias('2026-09-01', '2026-10-15');
    const nov = await cita('2026-11-10');
    const dic = await cita('2026-12-20');
    const adm = await sesion('adm.norte@clinica.com');
    expect((await marcar(adm, nov, 'No asistió', 'Registro tardío')).status).toBe(200);
    expect(await suspension()).toBeUndefined();
    const med = await como('2026-12-20T09:30:00', 'dr.nunez@clinica.com');
    await marcar(med, dic, 'No asistió');
    expect((await suspension()).hasta).toBe('19/01/2027');
  });

  it('TC-7.2-07 Extender la suspensión con una nueva inasistencia @P2', async () => {
    const dic20 = await cita('2026-12-20', 'Confirmada', '10:00');
    await suspenderAna();
    const med = await como('2026-12-20T10:30:00', 'dr.nunez@clinica.com');
    await marcar(med, dic20, 'No asistió');
    expect((await suspension()).hasta).toBe('19/01/2027');
    expect((await avisos()).at(-1)).toContain(T.suspensionExtendida('19/01/2027'));
  });

  it('TC-7.2-08 Permitir el levantamiento manual solo al Administrador general @P2 @seguridad', async () => {
    await suspenderAna();
    const ana = (await sql(`SELECT id FROM usuario WHERE correo = 'ana@correo.com'`))[0].id;
    const adm = await sesion('adm.norte@clinica.com');
    const r1 = await post(`/admin/suspensiones/${ana}/levantar`, { motivo: 'Caso revisado' }, { token: adm });
    expect(r1.status).toBe(403);
    expect(await sql(`SELECT 1 FROM auditoria WHERE accion = 'Levantamiento de suspensión' AND resultado = 'Denegado'`)).toHaveLength(1);
    expect((await suspension()).levantada_en).toBeNull();
    const laura = await sesion('laura@clinica.com');
    const r2 = await post(`/admin/suspensiones/${ana}/levantar`, { motivo: 'Caso revisado' }, { token: laura });
    expect(r2.status).toBe(200);
    expect((await suspension()).levantada_en).not.toBeNull();
    const [aud] = await sql(`SELECT detalle FROM auditoria WHERE accion = 'Levantamiento de suspensión' AND resultado = 'Éxito'`);
    expect(aud.detalle.motivo).toBe('Caso revisado');
  });

  it('TC-7.2-09 Levantar la suspensión en la misma transacción que la corrección (20 repeticiones) @P3 @concurrencia', async () => {
    const { tercera, med } = await suspenderAna();
    const [t] = await crearTurnos('Peña', 'Sede Norte', 'Dermatología', ['2026-12-28T09:00']);
    const ana = await sesion('ana@correo.com');
    let creadas = 0;
    for (let i = 0; i < 20; i++) {
      expect((await marcar(med, tercera, 'Atendida', `Corrección ${i}`)).status).toBe(200);
      const r = await retener(ana, t);
      if (r.status === 201) creadas++;
      expect((await del(`/retenciones/${r.body.id}`, { token: ana })).status).toBe(200);
      expect((await marcar(med, tercera, 'No asistió', `Corrección ${i}b`)).status).toBe(200);
    }
    expect(creadas).toBe(20);
  });

  it('TC-7.2-10 Desactivar la política con umbral 0 @P3 @parametros', async () => {
    await cambiarParametros({ 'PAR-21umbral': 0 });
    await suspenderAna();
    expect(await suspension()).toBeUndefined();
  });
});
