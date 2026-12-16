/**
 * Casos de HU-3.2, HU-3.3 y HU-3.5 que la Fase 3 dejó manuales o sin prueba (automatización V7).
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { T } from '@medireserva/mensajes';
import {
  auditoria,
  catalogo,
  cerrarBd,
  citaEps,
  citaPagada,
  crearTurnos,
  del,
  estadoTurno,
  fijarReloj,
  get,
  horas,
  idUsuario,
  ipNueva,
  pacientesDePrueba,
  pagar,
  pasarela,
  post,
  reiniciar,
  retener,
  sesion,
  sql,
  TARJETA,
} from '../../soporte/cliente';

const fila = async (id: string) => (await sql(`SELECT estado, monto, turno_id FROM cita WHERE id = $1`, [id]))[0];
const reembolsosDe = (citaId: string) => sql(`SELECT r.monto FROM reembolso r JOIN pago p ON p.id = r.pago_id WHERE p.cita_id = $1`, [citaId]);

describe('HU-3.2 Bloqueos de agenda (V7) @inc1', () => {
  let med: string;
  beforeEach(async () => {
    await reiniciar();
    await fijarReloj('2026-12-15T10:00:00');
    med = await sesion('dr.nunez@clinica.com');
  });
  afterAll(cerrarBd);
  const bloquear = (b: Record<string, unknown>, tk = med) => post('/bloqueos', { motivo: 'Congreso', ...b }, { token: tk });

  it('TC-3.2-02 Bloquear un rango que cruza medianoche y cambio de año @P1', async () => {
    const dias = ['2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04', '2027-01-05'];
    const inicios = dias.flatMap((d) => [`${d}T08:00`, `${d}T19:40`, `${d}T22:00`, `${d}T23:40`]);
    const ids = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', inicios);
    const r = await bloquear({ inicio: '2026-12-31T22:00', fin: '2027-01-05T06:00' });
    expect(r.status).toBe(200);
    const estados = Object.fromEntries(await Promise.all(inicios.map(async (h, i) => [h, await estadoTurno(ids[i])])));
    expect(estados['2026-12-31T08:00']).toBe('Libre');
    expect(estados['2026-12-31T19:40']).toBe('Libre');
    expect(estados['2026-12-31T22:00']).toBe('Bloqueado');
    for (const d of dias.slice(1, 5)) for (const h of ['08:00', '19:40', '22:00', '23:40']) expect(estados[`${d}T${h}`], `${d} ${h}`).toBe('Bloqueado');
    expect(estados['2027-01-05T08:00']).toBe('Libre');
  });

  it('TC-3.2-03 Bloquear un rango que incluye el 29/02 de un año bisiesto @P1', async () => {
    await fijarReloj('2028-01-15T10:00:00');
    med = await sesion('dr.nunez@clinica.com');
    const dias = ['2028-02-27', '2028-02-28', '2028-02-29', '2028-03-01', '2028-03-02', '2028-03-03'];
    const ids = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', dias.map((d) => `${d}T09:00`));
    const r = await bloquear({ inicio: '2028-02-27T00:00', fin: '2028-03-02T23:59' });
    expect(r.status).toBe(200);
    expect(r.body.turnosBloqueados).toBe(5);
    expect(await Promise.all(ids.map(estadoTurno))).toEqual(['Bloqueado', 'Bloqueado', 'Bloqueado', 'Bloqueado', 'Bloqueado', 'Libre']);
  });

  it('TC-3.2-04 Validar la longitud del motivo en sus bordes (0, 1, 200 y 201) @P1', async () => {
    await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-21T09:00', '2026-12-22T09:00']);
    const vacio = await bloquear({ fecha: '2026-12-21', motivo: '' });
    expect(vacio.status).toBe(400);
    expect(vacio.body.mensaje).toBe('El motivo es obligatorio');
    const uno = await bloquear({ fecha: '2026-12-21', motivo: 'X' });
    expect(uno.status).toBe(200);
    expect(uno.body.motivo).toBe('X');
    const dos = await bloquear({ fecha: '2026-12-22', motivo: 'a'.repeat(200) });
    expect(dos.status).toBe(200);
    expect((await sql(`SELECT motivo FROM bloqueo WHERE id = $1`, [dos.body.id]))[0].motivo).toHaveLength(200);
    const largo = await bloquear({ fecha: '2026-12-23', motivo: 'a'.repeat(201) });
    expect(largo.status).toBe(400);
    expect(largo.body.mensaje).toBe('El motivo admite máximo 200 caracteres');
  });

  it('TC-3.2-05 Desbloquear y volver a publicar los turnos en ≤ 5 s, con la eliminación auditada @P1', async () => {
    const ids = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-22T09:00', '2026-12-22T09:20']);
    const b = await bloquear({ fecha: '2026-12-22' });
    expect(await estadoTurno(ids[0])).toBe('Bloqueado');
    const t0 = Date.now();
    expect((await del(`/bloqueos/${b.body.id}`, { token: med })).status).toBe(200);
    const c = await catalogo();
    const r = await get(`/busqueda?${new URLSearchParams({ especialidadId: c.esp('Dermatología'), desde: '2026-12-22', hasta: '2026-12-22' })}`, { ip: ipNueva() });
    expect(Date.now() - t0).toBeLessThanOrEqual(5000);
    expect(r.body.entradas[0].dias[0].cantidad).toBe(2);
    expect(await Promise.all(ids.map(estadoTurno))).toEqual(['Libre', 'Libre']);
    expect(await auditoria(`accion = 'Eliminación de bloqueo' AND resultado = 'Éxito'`)).toHaveLength(1);
  });
});

describe('HU-3.3 Elegir turno en una cita afectada (V7) @inc4', () => {
  let ana: string;
  let med: string;
  let c: Awaited<ReturnType<typeof catalogo>>;
  beforeEach(async () => {
    await reiniciar();
    await fijarReloj('2026-12-15T10:00:00');
    ana = await sesion('ana@correo.com');
    med = await sesion('dr.nunez@clinica.com');
    c = await catalogo();
  });
  afterAll(cerrarBd);
  const bloquear23 = () => post('/bloqueos', { fecha: '2026-12-23', motivo: 'Incapacidad', confirmar: true }, { token: med });
  const elegir = async (tk: string, citaId: string, turnoId: string) => {
    const r = await post(`/citas/${citaId}/reprogramacion/retener`, { turnoId }, { token: tk });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return post(`/citas/${citaId}/reprogramacion/confirmar`, { retencionId: r.body.id }, { token: tk });
  };

  it('TC-3.3-14 No devolver la diferencia si el copago de la nueva sede es menor (14.875 → 10.000) @P1', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-23T09:00']);
    const e = await citaEps(ana, t);
    expect(e.monto).toBe(14875);
    await bloquear23();
    await sql(`INSERT INTO tarifa (id, especialidad_id, sede_id, valor, vigente_desde) VALUES (gen_random_uuid(), $1, $2, 85000, '2026-01-01') ON CONFLICT DO NOTHING`, [c.esp('Dermatología'), c.sede('Sede Centro')]);
    await sql(
      `INSERT INTO convenio_eps (id, eps_id, especialidad_id, sede_id, cubierta, tipo, valor, requiere_autorizacion, vigente_desde, creado_en)
       SELECT gen_random_uuid(), e.id, $1, $2, true, 'fijo', 10000, false, '2026-01-01', now() FROM eps e WHERE e.nombre = 'EPS Andina'`,
      [c.esp('Dermatología'), c.sede('Sede Centro')],
    );
    const [nuevo] = await crearTurnos('Peña', 'Sede Centro', 'Dermatología', ['2026-12-26T10:00']);
    const k = await elegir(ana, e.citaId, nuevo);
    expect(k.status).toBe(200);
    expect((await fila(e.citaId)).estado).toBe('Confirmada');
    expect(await reembolsosDe(e.citaId)).toEqual([]);
  });

  it('TC-3.3-16 Permitir elegir turno con un pago en verificación o con suspensión @P1', async () => {
    const rosaId = await idUsuario('rosa@correo.com');
    await sql(`UPDATE usuario SET estado_celular = 'verificado' WHERE id = $1`, [rosaId]);
    const [ta, tr] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-23T09:00', '2026-12-23T10:00']);
    const xa = await citaPagada(ana, ta);
    const rosa = await sesion('rosa@correo.com');
    const xr = await citaPagada(rosa, tr);
    await bloquear23();
    await sql(`INSERT INTO suspension (id, usuario_id, hasta, motivo, creado_en) VALUES (gen_random_uuid(), $1, '2027-01-10', 'Inasistencias', now())`, [rosaId]);
    // Ana tiene además un pago En verificación desde hace 3 min
    const [otro] = await crearTurnos('Ortiz', 'Sede Norte', 'Dermatología', ['2026-12-28T09:00']);
    await fijarReloj('2026-12-15T10:07:00');
    ana = await sesion('ana@correo.com');
    const ret = (await retener(ana, otro)).body.id;
    await pasarela.control({ sinRespuesta: true });
    expect((await pagar(ana, ret, TARJETA.aprobada)).body.estado).toBe('En verificación');
    await pasarela.control({ sinRespuesta: false });
    await fijarReloj('2026-12-15T10:10:00');
    ana = await sesion('ana@correo.com');
    const [n1, n2] = await crearTurnos('Peña', 'Sede Norte', 'Dermatología', ['2026-12-26T09:00', '2026-12-26T10:00']);
    expect((await elegir(ana, xa.citaId, n1)).status).toBe(200);
    expect((await elegir(await sesion('rosa@correo.com'), xr.citaId, n2)).status).toBe(200);
    expect(await fila(xa.citaId)).toMatchObject({ estado: 'Confirmada', turno_id: n1 });
    expect(await fila(xr.citaId)).toMatchObject({ estado: 'Confirmada', turno_id: n2 });
  });

  it('TC-3.3-17 No contar la propia cita afectada en el límite de 3 citas @P1', async () => {
    const [a, b, d] = await crearTurnos('Núñez', 'Sede Norte', 'Medicina general', ['2026-12-23T09:00', '2026-12-28T09:00', '2026-12-29T09:00']);
    const x = await citaPagada(ana, a);
    await citaPagada(ana, b);
    await citaPagada(ana, d);
    await bloquear23();
    const [nuevo] = await crearTurnos('Núñez', 'Sede Norte', 'Medicina general', ['2026-12-26T11:00']);
    expect((await elegir(ana, x.citaId, nuevo)).status).toBe(200);
    expect((await fila(x.citaId)).estado).toBe('Confirmada');
    expect(await sql(`SELECT 1 FROM cita WHERE paciente_id = $1 AND estado = 'Confirmada'`, [await idUsuario('ana@correo.com')])).toHaveLength(3);
  });
});

describe('HU-3.5 Agenda del día (V7) @inc2', () => {
  beforeEach(async () => {
    await reiniciar();
    await fijarReloj('2026-12-15T06:00:00');
  });
  afterAll(cerrarBd);

  it('TC-3.5-01 Mostrar al médico sus 10 citas del día ordenadas, sin las de la Dra. Peña @P3', async () => {
    const mias = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', horas('2026-12-15', '08:00', '11:20'));
    const pena = await crearTurnos('Peña', 'Sede Norte', 'Dermatología', horas('2026-12-15', '08:00', '09:40'));
    const tokens = await pacientesDePrueba('agenda', [...mias, ...pena].map((_, i) => `+5730066600${String(i).padStart(2, '0')}`));
    const citas = [];
    for (const [i, t] of [...mias, ...pena].entries()) citas.push(await citaPagada(tokens[i], t));
    await sql(`UPDATE cita SET estado = 'Cancelada por paciente' WHERE id = $1`, [citas[4].citaId]);
    const nunez = await sesion('dr.nunez@clinica.com');
    const r = await get('/agenda-dia?fecha=2026-12-15', { token: nunez });
    expect(r.status).toBe(200);
    expect(r.body.citas).toHaveLength(10);
    expect(r.body.citas.map((x: any) => x.hora)).toEqual(horas('2026-12-15', '08:00', '11:20').map((h) => h.slice(11)));
    expect(r.body.citas.every((x: any) => x.medico === 'Dr. Andrés Núñez')).toBe(true);
    expect(r.body.citas[0]).toMatchObject({ paciente: 'Prueba Volumen', especialidad: 'Dermatología', estado: 'Confirmada', estadoPago: 'Aprobado', cobertura: 'Particular' });
    expect(r.body.citas[0].documento).toMatch(/^CC agenda\d+$/);
    expect(r.body.citas[4].estado).toBe('Cancelada por paciente');
  });

  it('TC-3.5-02 (API) Verificar que la agenda no expone datos de tarjeta @P3', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-15T09:00']);
    await citaPagada(await sesion('ana@correo.com'), t);
    for (const correo of ['dr.nunez@clinica.com', 'rec.norte@clinica.com']) {
      const r = await get('/agenda-dia?fecha=2026-12-15', { token: await sesion(correo) });
      const json = JSON.stringify(r.body);
      expect(r.body.citas).toHaveLength(1);
      expect(json).not.toMatch(/4111|1111|411111|ultimos4|tarjeta|tok_|token/i);
    }
  });

  it('TC-3.5-03 (API) Filtrar la agenda de la sede por médico @P3', async () => {
    const c = await catalogo();
    await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-15T09:00']);
    await crearTurnos('Ortiz', 'Sede Norte', 'Dermatología', ['2026-12-15T09:20']);
    await crearTurnos('Peña', 'Sede Norte', 'Dermatología', ['2026-12-15T09:40']);
    const tk = await pacientesDePrueba('filtro', ['+573007770001', '+573007770002', '+573007770003']);
    const turnos = await sql(`SELECT id FROM turno ORDER BY inicio`);
    for (const [i, t] of turnos.entries()) await citaPagada(tk[i], t.id);
    const rec = await sesion('rec.norte@clinica.com');
    const todas = await get('/agenda-dia?fecha=2026-12-15', { token: rec });
    expect(todas.body.citas).toHaveLength(3);
    expect(todas.body.medicos.map((m: any) => m.nombre).sort()).toEqual(['Dr. Andrés Núñez', 'Dra. Lucía Peña', 'Dra. Patricia Ortiz']);
    const r = await get(`/agenda-dia?fecha=2026-12-15&medicoId=${c.medico('Núñez')}`, { token: rec });
    expect(r.body.citas.map((x: any) => `${x.medico} · ${x.sede}`)).toEqual(['Dr. Andrés Núñez · Sede Norte']);
  });

  it('TC-3.5-04 Responder 403 a la agenda de otra sede, auditado @P3', async () => {
    const c = await catalogo();
    const rec = await sesion('rec.norte@clinica.com');
    const r = await get(`/agenda-dia?fecha=2026-12-15&sedeId=${c.sede('Sede Sur')}`, { token: rec });
    expect(r.status).toBe(403);
    expect(await auditoria(`accion = 'Consulta de agenda del día' AND resultado = 'Denegado'`)).toHaveLength(1);
    const propia = await get(`/agenda-dia?fecha=2026-12-15&sedeId=${c.sede('Sede Norte')}`, { token: rec });
    expect(propia.status).toBe(200);
  });
});
