import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { T } from '@medireserva/mensajes';
import {
  auditoria,
  cambiarParametros,
  cerrarBd,
  citaEps,
  citaPagada,
  correosPara,
  crearTurnos,
  estadoTurno,
  fijarConvenio,
  fijarReloj,
  get,
  pasarela,
  post,
  procesarTrabajos,
  reiniciar,
  sesion,
  simEps,
  sql,
} from '../../soporte/cliente';

const cotizar = (tk: string, id: string) => get(`/citas/${id}/cancelacion`, { token: tk });
const cancelar = (tk: string, id: string, montoMostrado?: number) => post(`/citas/${id}/cancelar`, montoMostrado === undefined ? {} : { montoMostrado }, { token: tk });
const reembolsos = () => sql(`SELECT r.monto, r.estado, r.motivo FROM reembolso r ORDER BY r.creado_en`);

describe('HU-6.2 Cancelar mi cita @inc3', () => {
  let ana: string;
  /** Mueve el reloj simulado y renueva la sesión de Ana (la inactividad de 30 min la vence). */
  const reloj = async (h: string) => {
    await fijarReloj(h);
    ana = await sesion('ana@correo.com');
  };
  let turno: string;
  let cita: { citaId: string; codigo: string };
  beforeEach(async () => {
    await reiniciar();
    await reloj('2026-12-15T10:00:00');
    ana = await sesion('ana@correo.com');
    [turno] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    cita = await citaPagada(ana, turno);
  });
  afterAll(cerrarBd);

  it('TC-6.2-01 Con 24 h exactas se devuelve el 100 % @P1', async () => {
    await reloj('2026-12-17T09:00:00');
    const k = await cotizar(ana, cita.citaId);
    expect(k.body.texto).toBe('Te devolveremos 85.000 COP');
    const c = await cancelar(ana, cita.citaId, k.body.reembolso);
    expect(c.body).toMatchObject({ estado: 'Cancelada por paciente', reembolso: 85000 });
    expect(await reembolsos()).toEqual([{ monto: 85000, estado: expect.any(String), motivo: 'cancelacion' }]);
  });

  it('TC-6.2-02 Con 23 h 59 min 59 s no hay reembolso (PAR-11 = 100 %) @P1', async () => {
    await reloj('2026-12-17T09:00:01');
    const k = await cotizar(ana, cita.citaId);
    expect(k.body.texto).toBe('Te devolveremos 0 COP');
    const c = await cancelar(ana, cita.citaId, 0);
    expect(c.body.estado).toBe('Cancelada por paciente');
    expect(await reembolsos()).toHaveLength(0);
  });

  it('TC-6.2-03 Con más de 24 h se devuelve el 100 % @P1', async () => {
    await reloj('2026-12-17T08:59:59');
    expect((await cancelar(ana, cita.citaId, 85000)).body.reembolso).toBe(85000);
  });

  it('TC-6.2-04 Cancelación tardía: turno Libre al instante y recordatorio de 2 h anulado @P1', async () => {
    await reloj('2026-12-18T06:00:00');
    const antes = await sql(`SELECT plantilla FROM notificacion WHERE cita_id = $1 AND resultado IS NULL AND plantilla LIKE 'recordatorio%'`, [cita.citaId]);
    expect(antes.map((x) => x.plantilla)).toContain('recordatorio_2h');
    await cancelar(ana, cita.citaId, 0);
    expect(await estadoTurno(turno)).toBe('Libre');
    const luis = await sesion('luis@correo.com');
    const b = await get('/busqueda?especialidadId=' + (await sql(`SELECT id FROM especialidad WHERE nombre = 'Dermatología'`))[0].id + '&desde=2026-12-18&hasta=2026-12-18', { token: luis });
    expect(JSON.stringify(b.body)).toContain('"cantidad":1');
    const pendientes = await sql(`SELECT resultado FROM notificacion WHERE cita_id = $1 AND plantilla = 'recordatorio_2h'`, [cita.citaId]);
    expect(pendientes.every((x) => x.resultado === T.descartadoCancelada)).toBe(true);
    expect(await reembolsos()).toHaveLength(0);
  });

  it('TC-6.2-05 Cita con copago 0 se cancela sin registro de reembolso @P1', async () => {
    await fijarConvenio('EPS Andina', 'Dermatología', { valor: 0 });
    const [t2] = await crearTurnos('Ortiz', 'Sede Norte', 'Dermatología', ['2026-12-19T09:00']);
    const c0 = await citaEps(ana, t2);
    expect(c0.monto).toBe(0);
    await reloj('2026-12-17T09:00:00');
    const c = await cancelar(ana, c0.citaId);
    expect(c.body).toMatchObject({ estado: 'Cancelada por paciente', reembolso: 0 });
    expect((await sql(`SELECT count(*)::int n FROM reembolso r JOIN pago p ON p.id = r.pago_id WHERE p.cita_id = $1`, [c0.citaId]))[0].n).toBe(0);
  });

  it('TC-6.2-06 Dos cancelaciones simultáneas: una sola cancelación y un solo reembolso @P1 @concurrencia', async () => {
    const otra = await sesion('ana@correo.com');
    const [a, b] = await Promise.all([cancelar(ana, cita.citaId, 85000), cancelar(otra, cita.citaId, 85000)]);
    const estados = [a.status, b.status].sort();
    expect(estados).toEqual([200, 409]);
    expect([a.body.mensaje, b.body.mensaje]).toContain('Esta cita ya fue cancelada');
    expect(await reembolsos()).toHaveLength(1);
  });

  it('TC-6.2-07 Atendida, Cancelada o ya iniciada: mensajes exactos y HTTP 409 sin cambios @P1', async () => {
    const [t2, t3] = await crearTurnos('Ortiz', 'Sede Norte', 'Dermatología', ['2026-12-19T09:00', '2026-12-20T09:00']);
    const atendida = await citaPagada(ana, t2);
    await sql(`UPDATE cita SET estado = 'Atendida' WHERE id = $1`, [atendida.citaId]);
    const a = await cancelar(ana, atendida.citaId);
    expect([a.status, a.body.mensaje]).toEqual([409, 'Esta cita ya fue atendida']);
    const cancelada = await citaPagada(ana, t3);
    await cancelar(ana, cancelada.citaId);
    const c = await cancelar(ana, cancelada.citaId);
    expect([c.status, c.body.mensaje]).toEqual([409, 'Esta cita ya fue cancelada']);
    await reloj('2026-12-18T09:01:00');
    const e = await cancelar(ana, cita.citaId);
    expect([e.status, e.body.mensaje]).toEqual([409, 'La cita ya empezó y no se puede cancelar']);
    expect((await sql(`SELECT estado FROM cita WHERE id = $1`, [cita.citaId]))[0].estado).toBe('Confirmada');
  });

  it('TC-6.2-08 Cancelar la cita de otra persona: 403, cita intacta y auditado @P1', async () => {
    const luis = await sesion('luis@correo.com');
    const r = await cancelar(luis, cita.citaId);
    expect(r.status).toBe(403);
    expect((await sql(`SELECT estado FROM cita WHERE id = $1`, [cita.citaId]))[0].estado).toBe('Confirmada');
    expect((await auditoria(`accion = 'Cancelación de cita' AND resultado = 'Denegado'`)).length).toBeGreaterThanOrEqual(1);
  });

  it('TC-6.2-09 La cotización cruzó el límite: no se aplica y pide confirmar de nuevo @P1', async () => {
    await reloj('2026-12-17T08:59:50');
    const k = await cotizar(ana, cita.citaId);
    expect(k.body.texto).toBe('Te devolveremos 85.000 COP');
    await reloj('2026-12-17T09:00:05');
    const c = await cancelar(ana, cita.citaId, k.body.reembolso);
    expect(c.status).toBe(409);
    expect(c.body.mensaje).toBe('El plazo de cancelación gratuita terminó a las 09:00. Si cancelas ahora no hay reembolso. ¿Deseas cancelar igual?');
    expect((await sql(`SELECT estado FROM cita WHERE id = $1`, [cita.citaId]))[0].estado).toBe('Confirmada');
    const d = await cancelar(ana, cita.citaId, c.body.reembolso);
    expect(d.body).toMatchObject({ estado: 'Cancelada por paciente', reembolso: 0 });
  });

  it('TC-6.2-10 Reembolso parcial con PAR-11 = 33 %: redondeo al peso y mismo monto a la pasarela @P1', async () => {
    await cambiarParametros({ 'PAR-11': 33 });
    const casos = [
      [85005, 56953],
      [85000, 56950],
      [85001, 56951],
      [85050, 56984],
    ];
    const turnos = await crearTurnos('Ortiz', 'Sede Norte', 'Dermatología', ['2026-12-19T09:00', '2026-12-19T09:20', '2026-12-19T09:40', '2026-12-19T10:00']);
    await cancelar(ana, cita.citaId);
    for (let i = 0; i < casos.length; i++) {
      const [pagado, reembolso] = casos[i];
      await sql(`UPDATE tarifa SET valor = $1 WHERE especialidad_id = (SELECT id FROM especialidad WHERE nombre = 'Dermatología')`, [pagado]);
      const x = await citaPagada(ana, turnos[i]);
      await reloj('2026-12-18T23:00:00');
      const k = await cotizar(ana, x.citaId);
      expect(k.body.texto).toBe(`Te devolveremos ${reembolso.toLocaleString('es-CO').replace(/,/g, '.')} COP`);
      expect(k.body.penalidad).toBe(pagado - reembolso);
      await cancelar(ana, x.citaId, reembolso);
      await procesarTrabajos();
      const tx = (await pasarela.transacciones()).filter((t) => t.monto === pagado).at(-1);
      expect(tx.reembolsos[0].monto).toBe(reembolso);
      await reloj('2026-12-15T10:00:00');
    }
  });

  it('TC-6.2-11 Se usa el PAR-11 congelado al confirmar (100 %) aunque luego cambie a 33 % @P1', async () => {
    await cambiarParametros({ 'PAR-11': 33 });
    await reloj('2026-12-17T23:00:00');
    expect((await cotizar(ana, cita.citaId)).body.reembolso).toBe(0);
  });

  it('TC-6.2-12 Cita EPS: reembolso de 14.875 sin esperar a la EPS y, sin respuesta, bandeja de conciliación EPS @P1', async () => {
    await fijarConvenio('EPS Andina', 'Dermatología', { valor: 17.5, autorizacion: true });
    const [t2] = await crearTurnos('Ortiz', 'Sede Norte', 'Dermatología', ['2026-12-19T09:00']);
    const e = await citaEps(ana, t2, 'AUT-2026-778899');
    expect(e.monto).toBe(14875);
    await simEps.control({ modo: 'caida' });
    const c = await cancelar(ana, e.citaId);
    expect(c.body.reembolso).toBe(14875);
    expect((await sql(`SELECT r.monto FROM reembolso r JOIN pago p ON p.id = r.pago_id WHERE p.cita_id = $1`, [e.citaId]))[0].monto).toBe(14875);
    for (const m of ['10:01:00', '10:05:00', '10:15:00']) await reloj(`2026-12-15T${m}`);
    const laura = await sesion('laura@clinica.com');
    const b = await get('/admin/eps/anulaciones', { token: laura });
    expect(b.body.anulaciones[0]).toMatchObject({ autorizacion: 'AUT-2026-778899', estado: 'pendiente_gestion', eps: 'EPS Andina', intentos: 4 });
    expect((await simEps.estado()).anulaciones).toHaveLength(4);
  });

  it('TC-6.2-12 (EPS disponible) La anulación de la autorización se informa a EPS Andina @P1', async () => {
    await fijarConvenio('EPS Andina', 'Dermatología', { valor: 17.5, autorizacion: true });
    const [t2] = await crearTurnos('Ortiz', 'Sede Norte', 'Dermatología', ['2026-12-19T09:00']);
    const e = await citaEps(ana, t2, 'AUT-2026-778899');
    await cancelar(ana, e.citaId);
    await procesarTrabajos();
    expect((await simEps.estado()).anulaciones.at(-1)).toMatchObject({ numero: 'AUT-2026-778899', eps: 'EPS Andina' });
    expect((await sql(`SELECT estado FROM anulacion_eps`))[0].estado).toBe('anulada');
  });

  it('TC-6.2-13 Desde Reprogramación requerida: 100 % y "Cancelada por la clínica" @P1', async () => {
    const [t2] = await crearTurnos('Ortiz', 'Sede Norte', 'Dermatología', ['2026-12-16T15:00']);
    const x = await citaPagada(ana, t2);
    await sql(`UPDATE cita SET estado = 'Reprogramación requerida' WHERE id = $1`, [x.citaId]);
    await reloj('2026-12-16T10:00:00');
    expect((await cotizar(ana, x.citaId)).body.texto).toBe('Te devolveremos 85.000 COP');
    const c = await cancelar(ana, x.citaId, 85000);
    expect(c.body).toMatchObject({ estado: 'Cancelada por la clínica', reembolso: 85000 });
  });

  it('TC-6.4-01 Reembolso total completado: "Reembolsado", aviso exacto y "Devuelto" en Mis citas @P1', async () => {
    await cancelar(ana, cita.citaId, 85000);
    await procesarTrabajos();
    expect((await sql(`SELECT estado FROM pago WHERE cita_id = $1`, [cita.citaId]))[0].estado).toBe('Reembolsado');
    const correos = await correosPara('ana@correo.com', 3);
    expect(correos.some((c) => c.Text.includes('Te devolvimos 85.000 COP a tu tarjeta terminada en 1111. Puede tardar hasta 10 días hábiles en verse en tu extracto'))).toBe(true);
    const h = await get('/mis-citas?pestana=historial', { token: ana });
    expect(h.body.citas[0].detalle).toBe('Reembolsado 85.000 COP');
  });

  it('TC-6.4-07 Doble solicitud y monto mayor al cobrado: un solo reembolso y nunca más de 85.000 @P1', async () => {
    const otra = await sesion('ana@correo.com');
    await Promise.all([cancelar(ana, cita.citaId), cancelar(otra, cita.citaId)]);
    await procesarTrabajos();
    const txs = await pasarela.transacciones();
    const tx = txs.find((t) => t.monto === 85000);
    expect(tx.reembolsos).toHaveLength(1);
    expect(tx.reembolsos[0].monto).toBe(85000);
    expect((await reembolsos())[0].monto).toBeLessThanOrEqual(85000);
  });

  it('Cancelación notificada por correo con plantilla, canal y resultado registrados @P1', async () => {
    await cancelar(ana, cita.citaId, 85000);
    await procesarTrabajos();
    const n = await sql(`SELECT canal, plantilla, resultado FROM notificacion WHERE plantilla = 'cancelacion'`);
    expect(n).toContainEqual({ canal: 'correo', plantilla: 'cancelacion', resultado: 'enviado' });
  });
});
