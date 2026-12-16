import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { formatoCOP, T } from '@medireserva/mensajes';
import {
  cambiarParametros,
  catalogo,
  cerrarBd,
  citaEps,
  citaPagada,
  crearTurnos,
  estadoTurno,
  fijarConvenio,
  fijarReloj,
  get,
  ipNueva,
  marcaSimulada,
  pagar,
  pasarela,
  post,
  procesarTrabajos,
  reiniciar,
  retener,
  sesion,
  simEps,
  sql,
  TARJETA,
} from '../../soporte/cliente';

const fila = async (id: string) =>
  (await sql(`SELECT estado, reprogramaciones, monto, turno_id, cobertura, to_char(plazo_respuesta AT TIME ZONE 'America/Bogota', 'DD/MM/YYYY HH24:MI:SS') AS plazo FROM cita WHERE id = $1`, [id]))[0];
const reembolsos = (citaId?: string) =>
  sql(`SELECT r.monto, r.estado FROM reembolso r JOIN pago p ON p.id = r.pago_id WHERE ($1::uuid IS NULL OR p.cita_id = $1) ORDER BY r.creado_en`, [citaId ?? null]);
const alertas = (tipo: string) => sql(`SELECT detalle->>'texto' AS texto, sede_id FROM alerta WHERE tipo = $1 ORDER BY id`, [tipo]);
const notificaciones = (citaId: string, plantilla: string) => sql(`SELECT canal, texto FROM notificacion WHERE cita_id = $1 AND plantilla = $2 ORDER BY canal`, [citaId, plantilla]);
const txDe = async (pagoId: string) => (await pasarela.transacciones()).find((t) => t.referencia === `REF-${pagoId}`);
const bandera = (activa: boolean) => sql(`UPDATE bandera_funcionalidad SET activa = $1 WHERE nombre = 'gestion_citas_afectadas'`, [activa]);

describe('HU-3.3 Citas afectadas por la clínica, HU-3.2 y HU-2.4 con gestión de afectadas @inc4', () => {
  let ana: string;
  let med: string;
  let laura: string;
  let c: Awaited<ReturnType<typeof catalogo>>;
  /** Mueve el reloj y renueva las sesiones (la inactividad de 30 min las vence). */
  const reloj = async (h: string) => {
    await fijarReloj(h);
    ana = await sesion('ana@correo.com');
    med = await sesion('dr.nunez@clinica.com');
    laura = await sesion('laura@clinica.com');
  };
  const bloquear = (cuerpo: Record<string, unknown>, tk = med) => post('/bloqueos', { motivo: 'Incapacidad', ...cuerpo }, { token: tk });
  /** Cita de Ana pagada (85.000) con el Dr. Núñez en Sede Norte, Dermatología. */
  const citaAna = async (inicio: string) => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', [inicio]);
    return { turno: t, ...(await citaPagada(ana, t)) };
  };

  beforeEach(async () => {
    await reiniciar();
    await reloj('2026-12-15T10:00:00');
    c = await catalogo();
  });
  afterAll(cerrarBd);

  it('TC-3.3-01 Mostrar el impacto, confirmar el bloqueo y notificar a los afectados @P1', async () => {
    const turnos = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-23T09:00', '2026-12-23T09:20', '2026-12-23T09:40']);
    // Ana autorizó WhatsApp (HU-1.4): recibe el aviso por correo y por WhatsApp
    await sql(`UPDATE usuario SET whatsapp_activo = true WHERE correo = 'ana@correo.com'`);
    const citas = [];
    for (const [i, correo] of ['ana@correo.com', 'luis@correo.com', 'marta@correo.com'].entries()) citas.push(await citaPagada(await sesion(correo), turnos[i]));
    const sin = await bloquear({ fecha: '2026-12-23' });
    expect(sin.status).toBe(409);
    expect(sin.body.codigo).toBe('CONFIRMAR_IMPACTO');
    expect(sin.body.avisos).toEqual([T.impactoAfecta('bloqueo', 3)]);
    expect((await fila(citas[0].citaId)).estado).toBe('Confirmada');
    expect(await sql(`SELECT 1 FROM bloqueo`)).toHaveLength(0);
    const ok = await bloquear({ fecha: '2026-12-23', confirmar: true });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ afectadas: 3, canceladas: 0 });
    for (const x of citas) expect(await fila(x.citaId)).toMatchObject({ estado: 'Reprogramación requerida', plazo: '18/12/2026 10:00:00' });
    const n = await notificaciones(citas[0].citaId, 'cita_afectada');
    expect(n.map((x) => x.canal)).toEqual(['correo', 'whatsapp']);
    expect(n[0].texto).toContain('fue afectada por un cambio de la clínica');
    expect(n[0].texto).toContain('Tienes hasta el 18/12/2026 10:00');
    expect(await alertas('llamar_paciente')).toHaveLength(3);
    const adm = await alertas('citas_afectadas');
    expect(adm).toHaveLength(1);
    expect(adm[0].texto).toBe(T.alertaAdminAfectadas(3, 'bloqueo de agenda'));
    for (const t of turnos) expect(await estadoTurno(t)).toBe('Bloqueado');
  });

  it('TC-3.3-02 Elegir un nuevo turno en otra sede sin consumir la reprogramación @P1', async () => {
    const x = await citaAna('2026-12-23T09:00');
    await bloquear({ fecha: '2026-12-23', confirmar: true });
    const [nuevo] = await crearTurnos('Peña', 'Sede Sur', 'Dermatología', ['2026-12-26T10:00']);
    const mis = await get('/mis-citas', { token: ana });
    expect(mis.body.citas[0].acciones).toEqual([T.accionElegirTurno, T.accionCancelarRecibir]);
    const r = await post(`/citas/${x.citaId}/reprogramacion/retener`, { turnoId: nuevo }, { token: ana });
    expect(r.status).toBe(201);
    const k = await post(`/citas/${x.citaId}/reprogramacion/confirmar`, { retencionId: r.body.id }, { token: ana });
    expect(k.status).toBe(200);
    expect(k.body.mensaje).toBe(T.nuevoTurnoConfirmado);
    expect(await fila(x.citaId)).toMatchObject({ estado: 'Confirmada', reprogramaciones: 0, monto: 85000, turno_id: nuevo, plazo: null });
    expect(await reembolsos()).toHaveLength(0);
    await procesarTrabajos();
    expect((await sql(`SELECT count(*)::int n FROM notificacion WHERE cita_id = $1 AND plantilla = 'comprobante'`, [x.citaId]))[0].n).toBeGreaterThanOrEqual(1);
  });

  it('TC-3.3-03 Cancelar con reembolso total desde Reprogramación requerida @P1', async () => {
    const x = await citaAna('2026-12-23T09:00');
    await bloquear({ fecha: '2026-12-23', confirmar: true });
    const q = await get(`/citas/${x.citaId}/cancelacion`, { token: ana });
    expect(q.body.reembolso).toBe(85000);
    const r = await post(`/citas/${x.citaId}/cancelar`, { montoMostrado: 85000 }, { token: ana });
    expect(r.status).toBe(200);
    expect((await fila(x.citaId)).estado).toBe('Cancelada por la clínica');
    expect(await reembolsos(x.citaId)).toEqual([{ monto: 85000, estado: 'Reembolso pendiente' }]);
  });

  it('TC-3.3-04 Cancelar automáticamente al vencer el plazo de 72 h @P1', async () => {
    const x = await citaAna('2026-12-23T09:00');
    await bloquear({ fecha: '2026-12-23', confirmar: true });
    await reloj('2026-12-18T09:59:59');
    expect((await fila(x.citaId)).estado).toBe('Reprogramación requerida');
    await reloj('2026-12-18T10:00:00');
    expect((await fila(x.citaId)).estado).toBe('Cancelada por la clínica');
    expect((await reembolsos(x.citaId))[0].monto).toBe(85000);
    expect((await notificaciones(x.citaId, 'cancelacion_clinica'))[0].texto).toContain(T.plazoEleccionTermino);
    const r = await post(`/citas/${x.citaId}/reprogramacion/retener`, { turnoId: x.turno }, { token: ana });
    expect(r.body.mensaje).toBe(T.plazoEleccionTermino);
  });

  it('TC-3.3-05 No generar reembolso en una cita con copago 0 @P2', async () => {
    await fijarConvenio('EPS Andina', 'Dermatología', { valor: 0 });
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-23T09:00']);
    const e = await citaEps(ana, t);
    await bloquear({ fecha: '2026-12-23', confirmar: true });
    await post(`/citas/${e.citaId}/cancelar`, {}, { token: ana });
    expect((await fila(e.citaId)).estado).toBe('Cancelada por la clínica');
    expect(await sql(`SELECT 1 FROM reembolso`)).toHaveLength(0);
  });

  it('TC-3.3-06 Informar a la EPS la anulación de la autorización al cancelar, con reintento @P2', async () => {
    await fijarConvenio('EPS Andina', 'Dermatología', { valor: 17.5, autorizacion: true });
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-23T09:00']);
    const e = await citaEps(ana, t, 'AUT-2026-778899');
    await bloquear({ fecha: '2026-12-23', confirmar: true });
    await simEps.control({ modo: 'timeout' });
    await post(`/citas/${e.citaId}/cancelar`, {}, { token: ana });
    expect((await reembolsos(e.citaId))[0].monto).toBe(14875);
    await procesarTrabajos();
    await simEps.control({ modo: 'activa' });
    await reloj('2026-12-15T10:05:00');
    expect((await sql(`SELECT estado FROM anulacion_eps`))[0].estado).toBe('anulada');
    expect((await simEps.estado()).anulaciones.at(-1)).toMatchObject({ numero: 'AUT-2026-778899' });
  });

  it('TC-3.3-07 Fijar el plazo en el corte de 2 h antes del turno @P1', async () => {
    const x = await citaAna('2026-12-16T09:00');
    await reloj('2026-12-15T17:00:00');
    await bloquear({ fecha: '2026-12-16', confirmar: true });
    expect((await fila(x.citaId)).plazo).toBe('16/12/2026 07:00:00');
    expect((await get('/mis-citas', { token: ana })).body.citas[0].plazo).toBe('16/12/2026 07:00');
  });

  it('TC-3.3-08 Aplicar el plazo útil mínimo de 1 h en el borde exacto @P1 @borde', async () => {
    const x = await citaAna('2026-12-16T12:00');
    await reloj('2026-12-16T09:00:00');
    await bloquear({ fecha: '2026-12-16', confirmar: true });
    expect(await fila(x.citaId)).toMatchObject({ estado: 'Reprogramación requerida', plazo: '16/12/2026 10:00:00' });
    await reiniciar();
    await reloj('2026-12-15T10:00:00');
    const y = await citaAna('2026-12-16T12:00');
    await reloj('2026-12-16T09:00:01');
    const b = await bloquear({ fecha: '2026-12-16', confirmar: true });
    expect(b.body.canceladas).toBe(1);
    expect((await fila(y.citaId)).estado).toBe('Cancelada por la clínica');
    expect((await reembolsos(y.citaId))[0].monto).toBe(85000);
    expect(await alertas('llamar_paciente')).toHaveLength(1);
  });

  it('TC-3.3-09 Cancelar de inmediato un bloqueo dentro de la franja de 2 a 3 h @P2', async () => {
    const x = await citaAna('2026-12-16T12:00');
    await reloj('2026-12-16T09:59:59');
    await bloquear({ fecha: '2026-12-16', confirmar: true });
    expect((await fila(x.citaId)).estado).toBe('Cancelada por la clínica');
    expect(await notificaciones(x.citaId, 'cita_afectada')).toHaveLength(0);
  });

  it('TC-3.3-10 Avisar antes de confirmar un bloqueo con cancelación inmediata @P1', async () => {
    const x = await citaAna('2026-12-16T09:00');
    await reloj('2026-12-16T08:00:00');
    const a = await bloquear({ fecha: '2026-12-16' });
    expect(a.body.avisos).toContain(T.impactoInmediatas(1, '3 horas'));
    expect(a.body.avisos).toContain('1 cita empieza en menos de 3 horas y se cancelará de inmediato con devolución total');
    await bloquear({ fecha: '2026-12-16', confirmar: true });
    expect((await fila(x.citaId)).estado).toBe('Cancelada por la clínica');
    expect((await reembolsos(x.citaId))[0].monto).toBe(85000);
    expect((await alertas('llamar_paciente'))[0].texto).toBe('Llamar a Ana: cita 16/12/2026 09:00 cancelada por la clínica');
    const rec = await sesion('rec.norte@clinica.com');
    const v = await get('/alertas?tipo=llamar_paciente', { token: rec });
    expect(v.body.alertas.map((z: any) => z.texto)).toContain('Llamar a Ana: cita 16/12/2026 09:00 cancelada por la clínica');
  });

  it('TC-3.3-11 No modificar una cita ya iniciada al bloquear @P2', async () => {
    const turnos = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-16T09:00', '2026-12-16T09:20', '2026-12-16T09:40']);
    const x = await citaPagada(ana, turnos[0]);
    await reloj('2026-12-16T09:10:00');
    const a = await bloquear({ inicio: '2026-12-16T09:00', fin: '2026-12-16T12:00' });
    expect(a.body.avisos).toEqual([T.impactoIniciadas(1)]);
    const b = await bloquear({ inicio: '2026-12-16T09:00', fin: '2026-12-16T12:00', confirmar: true });
    expect(b.status).toBe(200);
    expect((await fila(x.citaId)).estado).toBe('Confirmada');
    expect(await estadoTurno(turnos[0])).toBe('Ocupado');
    expect(await estadoTurno(turnos[1])).toBe('Bloqueado');
    expect(await estadoTurno(turnos[2])).toBe('Bloqueado');
  });

  it('TC-3.3-12 Absorber la diferencia de tarifa particular al cambiar de sede @P2', async () => {
    const x = await citaAna('2026-12-23T09:00');
    await bloquear({ fecha: '2026-12-23', confirmar: true });
    const [nuevo] = await crearTurnos('Álvarez', 'Sede Sur', 'Dermatología', ['2026-12-26T10:00']);
    const r = await post(`/citas/${x.citaId}/reprogramacion/retener`, { turnoId: nuevo }, { token: ana });
    await post(`/citas/${x.citaId}/reprogramacion/confirmar`, { retencionId: r.body.id }, { token: ana });
    expect(await fila(x.citaId)).toMatchObject({ estado: 'Confirmada', monto: 85000 });
    expect(await sql(`SELECT 1 FROM pago WHERE cita_id = $1 AND estado = 'Aprobado'`, [x.citaId])).toHaveLength(1);
  });

  it('TC-3.3-13 Asumir la diferencia EPS en una sede sin convenio @P2', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-23T09:00']);
    const e = await citaEps(ana, t);
    await bloquear({ fecha: '2026-12-23', confirmar: true });
    await sql(`UPDATE convenio_eps SET sede_id = $1 WHERE eps_id = (SELECT id FROM eps WHERE nombre = 'EPS Andina')`, [c.sede('Sede Norte')]);
    const [nuevo] = await crearTurnos('Álvarez', 'Sede Sur', 'Dermatología', ['2026-12-26T10:00']);
    const r = await post(`/citas/${e.citaId}/reprogramacion/retener`, { turnoId: nuevo }, { token: ana });
    const k = await post(`/citas/${e.citaId}/reprogramacion/confirmar`, { retencionId: r.body.id }, { token: ana });
    expect(k.status).toBe(200);
    expect(await fila(e.citaId)).toMatchObject({ estado: 'Confirmada', cobertura: T.coberturaAsumida });
  });

  it('TC-3.3-15 Rechazar un nuevo turno que se solapa con otra cita @P2', async () => {
    const x = await citaAna('2026-12-23T09:00');
    const [otro] = await crearTurnos('Peña', 'Sede Norte', 'Medicina general', ['2026-12-26T10:00']);
    await citaPagada(ana, otro);
    await bloquear({ fecha: '2026-12-23', confirmar: true });
    const [nuevo] = await crearTurnos('Úsuga', 'Sede Norte', 'Dermatología', ['2026-12-26T10:00']);
    const r = await post(`/citas/${x.citaId}/reprogramacion/retener`, { turnoId: nuevo }, { token: ana });
    expect(r.status).toBe(409);
    expect(r.body.mensaje).toBe(T.citaMismaHora);
    expect((await fila(x.citaId)).estado).toBe('Reprogramación requerida');
  });

  it('TC-3.3-18 Resolver la carrera entre elección y vencimiento por hora del servidor @P1 @concurrencia', async () => {
    const x = await citaAna('2026-12-23T09:00');
    await bloquear({ fecha: '2026-12-23', confirmar: true });
    const [nuevo] = await crearTurnos('Peña', 'Sede Norte', 'Dermatología', ['2026-12-26T10:00']);
    await reloj('2026-12-18T09:59:00');
    const r = await post(`/citas/${x.citaId}/reprogramacion/retener`, { turnoId: nuevo }, { token: ana });
    const k = await post(`/citas/${x.citaId}/reprogramacion/confirmar`, { retencionId: r.body.id }, { token: ana });
    expect(k.status).toBe(200);
    await reloj('2026-12-18T10:00:00');
    expect((await fila(x.citaId)).estado).toBe('Confirmada');
    // Caso 2: llega a las 10:00:00 sin haber elegido
    await reiniciar();
    await reloj('2026-12-15T10:00:00');
    const y = await citaAna('2026-12-23T09:00');
    await bloquear({ fecha: '2026-12-23', confirmar: true });
    const [n2] = await crearTurnos('Peña', 'Sede Norte', 'Dermatología', ['2026-12-26T10:00']);
    await reloj('2026-12-18T10:00:00');
    const tarde = await post(`/citas/${y.citaId}/reprogramacion/retener`, { turnoId: n2 }, { token: ana });
    expect(tarde.body.mensaje).toBe(T.plazoEleccionTermino);
  });

  it('TC-3.3-19 Serializar cancelación del paciente y bloqueo: gana la cancelación @P2 @concurrencia', async () => {
    const x = await citaAna('2026-12-16T09:00');
    await reloj('2026-12-16T05:00:00');
    expect((await post(`/citas/${x.citaId}/cancelar`, {}, { token: ana })).status).toBe(200);
    const b = await bloquear({ fecha: '2026-12-16', confirmar: true });
    expect(b.body.afectadas ?? 0).toBe(0);
    expect((await fila(x.citaId)).estado).toBe('Cancelada por paciente');
    expect(await reembolsos()).toHaveLength(0);
  });

  it('TC-3.3-20 Serializar cancelación del paciente y bloqueo: gana el bloqueo @P2 @concurrencia', async () => {
    const x = await citaAna('2026-12-23T09:00');
    await reloj('2026-12-22T20:00:00');
    const q = await get(`/citas/${x.citaId}/cancelacion`, { token: ana });
    expect(q.body.reembolso).toBe(0);
    await bloquear({ fecha: '2026-12-23', confirmar: true });
    const r = await post(`/citas/${x.citaId}/cancelar`, { montoMostrado: 0 }, { token: ana });
    expect(r.status).toBe(409);
    expect(r.body.mensaje).toBe(T.afectadaSiCancelas(formatoCOP(85000)));
    const ok = await post(`/citas/${x.citaId}/cancelar`, { montoMostrado: 85000 }, { token: ana });
    expect(ok.status).toBe(200);
    expect(await reembolsos(x.citaId)).toHaveLength(1);
    expect((await reembolsos(x.citaId))[0].monto).toBe(85000);
  });

  it('TC-3.3-21 Ejecutar a las 04:00 un vencimiento que cae en mantenimiento @P3', async () => {
    const x = await citaAna('2026-12-20T04:00');
    await reloj('2026-12-17T02:00:00');
    await bloquear({ fecha: '2026-12-20', confirmar: true });
    expect((await fila(x.citaId)).plazo).toBe('20/12/2026 02:00:00');
    await reloj('2026-12-20T03:59:00');
    expect((await fila(x.citaId)).estado).toBe('Reprogramación requerida');
    await reloj('2026-12-20T04:00:00');
    expect((await fila(x.citaId)).estado).toBe('Cancelada por la clínica');
    expect((await reembolsos(x.citaId))[0].monto).toBe(85000);
  });

  it('TC-3.3-22 Aplicar un umbral de 6 h con PAR-17 (b) = 4 h y PAR-33 = 2 h @P2 @parametros', async () => {
    await cambiarParametros({ 'PAR-17b': 4, 'PAR-33': 120 });
    await reloj('2026-12-15T08:00:00');
    const x = await citaAna('2026-12-15T16:00');
    await reloj('2026-12-15T10:00:00');
    await bloquear({ fecha: '2026-12-15', confirmar: true });
    expect(await fila(x.citaId)).toMatchObject({ estado: 'Reprogramación requerida', plazo: '15/12/2026 12:00:00' });
    await reiniciar();
    await cambiarParametros({ 'PAR-17b': 4, 'PAR-33': 120 });
    await reloj('2026-12-15T08:00:00');
    const y = await citaAna('2026-12-15T16:00');
    await reloj('2026-12-15T10:00:01');
    const a = await bloquear({ fecha: '2026-12-15' });
    expect(a.body.avisos).toContain('1 cita empieza en menos de 6 horas y se cancelará de inmediato con devolución total');
    await bloquear({ fecha: '2026-12-15', confirmar: true });
    expect((await fila(y.citaId)).estado).toBe('Cancelada por la clínica');
  });

  it('TC-3.3-23 Aplicar un umbral de 1 h 30 min con PAR-17 (b) = 1 h y PAR-33 = 30 min @P2 @parametros', async () => {
    await cambiarParametros({ 'PAR-17b': 1, 'PAR-33': 30 });
    await reloj('2026-12-15T08:00:00');
    const x = await citaAna('2026-12-15T12:00');
    await reloj('2026-12-15T10:30:00');
    const a = await bloquear({ fecha: '2026-12-15' });
    expect(a.body.avisos).toEqual([T.impactoAfecta('bloqueo', 1)]);
    await bloquear({ fecha: '2026-12-15', confirmar: true });
    expect(await fila(x.citaId)).toMatchObject({ estado: 'Reprogramación requerida', plazo: '15/12/2026 11:00:00' });
    await reiniciar();
    await cambiarParametros({ 'PAR-17b': 1, 'PAR-33': 30 });
    await reloj('2026-12-15T08:00:00');
    const y = await citaAna('2026-12-15T12:00');
    await reloj('2026-12-15T10:30:01');
    const b = await bloquear({ fecha: '2026-12-15' });
    expect(b.body.avisos).toContain('1 cita empieza en menos de 1 h 30 min y se cancelará de inmediato con devolución total');
    await bloquear({ fecha: '2026-12-15', confirmar: true });
    expect((await fila(y.citaId)).estado).toBe('Cancelada por la clínica');
    expect((await reembolsos(y.citaId))[0].monto).toBe(85000);
  });

  // ---------------------------------------------------------------- HU-3.2 con gestión de afectadas

  it('TC-3.2-06 Rechazar el pago de una retención cubierta por un bloqueo sin llamar a la pasarela @P1', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-22T10:00']);
    const r = await retener(ana, t);
    const b = await bloquear({ fecha: '2026-12-22' });
    expect(b.body.avisos).toEqual([T.impactoRetenidas(1)]);
    await bloquear({ fecha: '2026-12-22', confirmar: true });
    const antes = (await pasarela.estado()).creadas;
    const p = await pagar(ana, r.body.id, TARJETA.aprobada);
    expect(p.status).toBe(409);
    expect(p.body.mensaje).toBe(T.horarioNoDisponibleSinCobro);
    expect((await pasarela.estado()).creadas).toBe(antes);
    expect(await estadoTurno(t)).toBe('Bloqueado');
  });

  it('TC-3.2-07 Pasar a Reprogramación requerida un pago en vuelo aprobado con 3 h o más @P1', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-22T10:00']);
    const r = await retener(ana, t);
    await pasarela.control({ pendiente: true });
    const p = await pagar(ana, r.body.id, TARJETA.aprobada);
    expect(p.body.estado).toBe('Pendiente');
    await fijarReloj('2026-12-15T10:00:02');
    await bloquear({ fecha: '2026-12-22', confirmar: true });
    await fijarReloj('2026-12-15T10:00:04');
    const tx = await txDe(p.body.id);
    await pasarela.forzar(tx.id, { estado: 'APPROVED', webhook: true, marcaTiempo: await marcaSimulada() });
    await procesarTrabajos();
    const [cita] = await sql(`SELECT id FROM cita WHERE retencion_id = $1`, [r.body.id]);
    expect((await fila(cita.id)).estado).toBe('Reprogramación requerida');
    expect(await notificaciones(cita.id, 'cita_afectada')).not.toHaveLength(0);
    expect(await sql(`SELECT 1 FROM pago WHERE estado = 'Aprobado'`)).toHaveLength(1);
  });

  it('TC-3.2-08 Cancelar por la clínica un pago en vuelo aprobado con menos de 3 h @P1', async () => {
    await reloj('2026-12-16T08:00:00');
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-16T09:30']);
    await fijarReloj('2026-12-16T08:00:01');
    const r = await retener(ana, t);
    await pasarela.control({ pendiente: true });
    const p = await pagar(ana, r.body.id, TARJETA.aprobada);
    await fijarReloj('2026-12-16T08:00:02');
    await bloquear({ fecha: '2026-12-16', confirmar: true });
    await fijarReloj('2026-12-16T08:00:03');
    const tx = await txDe(p.body.id);
    await pasarela.forzar(tx.id, { estado: 'APPROVED', webhook: true, marcaTiempo: await marcaSimulada() });
    await procesarTrabajos();
    const [cita] = await sql(`SELECT id FROM cita WHERE retencion_id = $1`, [r.body.id]);
    expect((await fila(cita.id)).estado).toBe('Cancelada por la clínica');
    expect((await reembolsos(cita.id))[0].monto).toBe(85000);
    expect((await notificaciones(cita.id, 'cancelacion_clinica'))[0].texto).toContain(T.canceladaMientrasPagabas);
    expect((await alertas('llamar_paciente'))[0].sede_id).toBe(c.sede('Sede Norte'));
  });

  it('TC-3.2-09 Dejar Bloqueado el turno si el pago en vuelo se rechaza @P2', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-22T10:00']);
    const r = await retener(ana, t);
    await pasarela.control({ pendiente: true });
    const p = await pagar(ana, r.body.id, TARJETA.aprobada);
    await bloquear({ fecha: '2026-12-22', confirmar: true });
    const tx = await txDe(p.body.id);
    await pasarela.forzar(tx.id, { estado: 'DECLINED', webhook: true, marcaTiempo: await marcaSimulada() });
    await procesarTrabajos();
    expect(await sql(`SELECT 1 FROM cita`)).toHaveLength(0);
    expect(await estadoTurno(t)).toBe('Bloqueado');
  });

  it('TC-3.2-10 Serializar bloqueo y reprogramación: gana la reprogramación @P2 @concurrencia', async () => {
    const x = await citaAna('2026-12-18T09:00');
    const [nuevo] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-21T10:00']);
    const r = await post(`/citas/${x.citaId}/reprogramacion/retener`, { turnoId: nuevo }, { token: ana });
    expect((await post(`/citas/${x.citaId}/reprogramacion/confirmar`, { retencionId: r.body.id }, { token: ana })).status).toBe(200);
    await bloquear({ fecha: '2026-12-21', confirmar: true });
    expect(await fila(x.citaId)).toMatchObject({ estado: 'Reprogramación requerida', turno_id: nuevo });
    expect(await estadoTurno(x.turno)).toBe('Libre');
  });

  it('TC-3.2-11 Serializar bloqueo y reprogramación: gana el bloqueo @P2 @concurrencia', async () => {
    const x = await citaAna('2026-12-18T09:00');
    const [nuevo] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-21T10:00']);
    const r = await post(`/citas/${x.citaId}/reprogramacion/retener`, { turnoId: nuevo }, { token: ana });
    await bloquear({ fecha: '2026-12-21', confirmar: true });
    const k = await post(`/citas/${x.citaId}/reprogramacion/confirmar`, { retencionId: r.body.id }, { token: ana });
    expect(k.status).toBe(409);
    expect(k.body.mensaje).toBe(T.turnoNoDisponible);
    expect(await fila(x.citaId)).toMatchObject({ estado: 'Confirmada', reprogramaciones: 0, turno_id: x.turno });
  });

  it('TC-3.2-12 Rechazar el bloqueo con citas antes del incremento 4 @P2 @bandera', async () => {
    await bandera(false);
    const turnos = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-23T09:00', '2026-12-23T09:20', '2026-12-23T09:40']);
    await citaPagada(ana, turnos[0]);
    await citaPagada(await sesion('luis@correo.com'), turnos[1]);
    await retener(await sesion('marta@correo.com'), turnos[2]);
    const b = await bloquear({ fecha: '2026-12-23', confirmar: true });
    expect(b.status).toBe(409);
    expect(b.body.mensaje).toBe(T.bloqueoAfecta(3));
    expect(b.body.mensaje).toContain('3 citas o reservas en curso');
    expect(await sql(`SELECT 1 FROM bloqueo`)).toHaveLength(0);
    await bandera(true);
  });

  it('TC-3.2-13 Medir el umbral al aprobarse un pago en vuelo @P2 @borde', async () => {
    // A: aprobado a las 06:00:00 para una cita de las 09:00 → faltan 3 h → Reprogramación requerida
    await reloj('2026-12-16T05:56:00');
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-16T09:00']);
    const r = await retener(ana, t);
    await pasarela.control({ pendiente: true });
    const p = await pagar(ana, r.body.id, TARJETA.aprobada);
    await bloquear({ fecha: '2026-12-16', confirmar: true });
    await fijarReloj('2026-12-16T06:00:00');
    let tx = await txDe(p.body.id);
    await pasarela.forzar(tx.id, { estado: 'APPROVED', webhook: true, marcaTiempo: await marcaSimulada() });
    await procesarTrabajos();
    let [cita] = await sql(`SELECT id FROM cita WHERE retencion_id = $1`, [r.body.id]);
    expect((await fila(cita.id)).estado).toBe('Reprogramación requerida');
    // B: aprobado a las 06:00:01 → Cancelada por la clínica con reembolso y alerta
    await reiniciar();
    await reloj('2026-12-16T05:56:00');
    const [t2] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-16T09:00']);
    const r2 = await retener(ana, t2);
    await pasarela.control({ pendiente: true });
    const p2 = await pagar(ana, r2.body.id, TARJETA.aprobada);
    await bloquear({ fecha: '2026-12-16', confirmar: true });
    await fijarReloj('2026-12-16T06:00:01');
    tx = await txDe(p2.body.id);
    await pasarela.forzar(tx.id, { estado: 'APPROVED', webhook: true, marcaTiempo: await marcaSimulada() });
    await procesarTrabajos();
    [cita] = await sql(`SELECT id FROM cita WHERE retencion_id = $1`, [r2.body.id]);
    expect((await fila(cita.id)).estado).toBe('Cancelada por la clínica');
    expect((await reembolsos(cita.id))[0].monto).toBe(85000);
    expect(await alertas('llamar_paciente')).toHaveLength(1);
  });

  // ---------------------------------------------------------------- HU-2.4 cierres con citas

  it('TC-2.4-04 Pedir confirmación y derivar a HU-3.3 un cierre con citas @P1', async () => {
    const inicios = ['14:00', '14:20', '14:40', '15:00', '15:20', '15:40', '16:00', '16:20'].map((h) => `2026-12-18T${h}`);
    const turnos = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', inicios);
    const pacientes = ['ana@correo.com', 'luis@correo.com', 'marta@correo.com', 'rosa@correo.com'];
    const citas: string[] = [];
    // Cada paciente puede tener 1 cita por especialidad y día (PAR-05b): se usan cuatro especialidades distintas en el mismo rango
    for (let i = 0; i < 8; i++) {
      const tk = await sesion(pacientes[i % 4]);
      if (i >= 4) await sql(`UPDATE turno SET especialidad_id = $2 WHERE id = $1`, [turnos[i], c.esp('Medicina general')]);
      if (i >= 4) await sql(`INSERT INTO medico_especialidad_sede VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [c.medico('Núñez'), c.esp('Medicina general'), c.sede('Sede Norte')]);
      citas.push((await citaPagada(tk, turnos[i])).citaId);
    }
    const adm = await sesion('adm.norte@clinica.com');
    const a = await post('/cierres', { sedeId: c.sede('Sede Norte'), inicio: '2026-12-18T14:00', fin: '2026-12-18T18:00' }, { token: adm });
    expect(a.status).toBe(409);
    expect(a.body.mensaje).toContain('Este cierre afecta 8 citas confirmadas');
    const b = await post('/cierres', { sedeId: c.sede('Sede Norte'), inicio: '2026-12-18T14:00', fin: '2026-12-18T18:00', confirmar: true }, { token: adm });
    expect(b.status).toBe(200);
    expect(b.body.afectadas).toBe(8);
    for (const id of citas) expect((await fila(id)).estado).toBe('Reprogramación requerida');
    expect((await sql(`SELECT count(DISTINCT cita_id)::int n FROM notificacion WHERE plantilla = 'cita_afectada'`))[0].n).toBe(8);
  });

  it('TC-2.4-05 Rechazar un cierre con citas antes del incremento 4 @P2 @bandera', async () => {
    await bandera(false);
    const x = await citaAna('2026-12-18T14:00');
    const adm = await sesion('adm.norte@clinica.com');
    const r = await post('/cierres', { sedeId: c.sede('Sede Norte'), inicio: '2026-12-18T14:00', fin: '2026-12-18T18:00' }, { token: adm });
    expect(r.status).toBe(409);
    expect(r.body.mensaje).toBe(T.cierreAfecta(1));
    expect((await fila(x.citaId)).estado).toBe('Confirmada');
    expect(await sql(`SELECT 1 FROM cierre_sede`)).toHaveLength(0);
    await bandera(true);
  });

  it('TC-2.4-06 Aceptar un cierre sin citas antes del incremento 4 @P2 @bandera', async () => {
    await bandera(false);
    await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T14:00']);
    const adm = await sesion('adm.norte@clinica.com');
    const r = await post('/cierres', { sedeId: c.sede('Sede Norte'), inicio: '2026-12-18T14:00', fin: '2026-12-18T18:00' }, { token: adm });
    expect(r.status).toBe(200);
    await procesarTrabajos();
    const b = await get(`/busqueda?especialidadId=${c.esp('Dermatología')}&sedeId=${c.sede('Sede Norte')}&desde=2026-12-18&hasta=2026-12-18`, { ip: ipNueva() });
    expect(JSON.stringify(b.body)).not.toContain('14:00');
    await bandera(true);
  });

  it('TC-2.4-07 Rechazar un cierre que cubre un turno Retenido antes del incremento 4 @P2 @bandera', async () => {
    await bandera(false);
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T14:00']);
    const r = await retener(ana, t);
    const adm = await sesion('adm.norte@clinica.com');
    const k = await post('/cierres', { sedeId: c.sede('Sede Norte'), inicio: '2026-12-18T14:00', fin: '2026-12-18T18:00' }, { token: adm });
    expect(k.status).toBe(409);
    expect(k.body.mensaje).toBe(T.cierreAfecta(1));
    expect((await sql(`SELECT estado FROM retencion WHERE id = $1`, [r.body.id]))[0].estado).toBe('activa');
    await bandera(true);
  });
});
