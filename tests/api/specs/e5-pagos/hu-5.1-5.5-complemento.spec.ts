/**
 * Casos de HU-5.1, HU-5.2 y HU-5.5 que la Fase 3 dejó manuales o sin prueba (automatización V7).
 */
import { createHmac } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { formatoCOP, T } from '@medireserva/mensajes';
import {
  API,
  cambiarParametros,
  cerrarBd,
  citaPagada,
  comprobantePdf,
  crearTurnos,
  del,
  estadoTurno,
  fijarReloj,
  get,
  marcaSimulada,
  pacientesDePrueba,
  pagar,
  pasarela,
  post,
  procesarTrabajos,
  reiniciar,
  retener,
  sesion,
  sql,
  TARJETA,
  textoPdf,
} from '../../soporte/cliente';

const SECRETO = process.env.SECRETO_WEBHOOK_PASARELA ?? 'secreto-de-prueba-solo-qa';
const txDe = async (pagoId: string) => (await pasarela.transacciones()).find((t) => t.referencia === `REF-${pagoId}`);
const pagoBd = async (id: string) => (await sql(`SELECT * FROM pago WHERE id = $1`, [id]))[0];
const citaDe = async (pagoId: string) => (await sql(`SELECT c.* FROM cita c JOIN pago p ON p.cita_id = c.id WHERE p.id = $1`, [pagoId]))[0];
async function webhook(evento: object, marca: number) {
  const firma = createHmac('sha256', SECRETO).update(`${marca}.${JSON.stringify(evento)}`).digest('hex');
  const r = await fetch(`${API}/pasarela/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-firma': firma, 'x-marca-tiempo': String(marca) }, body: JSON.stringify(evento) });
  return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
}
const evento = (id: string, tx: any, estado = 'APPROVED') => ({ id, tipo: 'transaction.updated', datos: { id: tx.id, referencia: tx.referencia, estado, monto: tx.monto } });

/** Pago sin respuesta que queda En verificación; la ventana se fija a `desde` (hora de Bogotá, "2026-12-15T10:00:00"). */
async function enVerificacion(tk: string, turno: string, desde?: string) {
  const ret = (await retener(tk, turno)).body.id;
  await pasarela.control({ sinRespuesta: true });
  const p = await pagar(tk, ret, TARJETA.aprobada);
  await pasarela.control({ sinRespuesta: false });
  expect(p.body.estado).toBe('En verificación');
  if (desde) await sql(`UPDATE pago SET verificacion_desde = ($2::timestamp AT TIME ZONE 'America/Bogota') WHERE id = $1`, [p.body.id, desde]);
  return { pagoId: p.body.id as string, ret: ret as string, tx: await txDe(p.body.id) };
}

describe('HU-5.1 Resumen de la reserva (V7, parte API) @inc2', () => {
  let ana: string;
  beforeEach(async () => {
    await reiniciar();
    await fijarReloj('2026-12-15T10:00:00');
    ana = await sesion('ana@correo.com');
  });
  afterAll(cerrarBd);

  it('TC-5.1-01 (API) El resumen trae los valores calculados por el servidor @P3', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const r = await retener(ana, t);
    const g = await get(`/retenciones/${r.body.id}`, { token: ana });
    expect(g.body).toMatchObject({
      medico: 'Dr. Andrés Núñez',
      especialidad: 'Dermatología',
      sede: 'Sede Norte',
      fecha: '18/12/2026',
      hora: '09:00',
      duracionMin: 20,
      monto: 85000,
      cancelacion: 'Cancelación gratuita hasta el 17/12/2026 a las 09:00',
      venceA: '10:10',
      aviso3DS: T.avisoTresDS(5),
    });
    expect(g.body.segundosRestantes).toBe(600);
  });

  it('TC-5.1-02 Conservar la tarifa congelada si cambia durante la retención (85.000 tras las 00:00) @P3', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2027-01-05T09:00']);
    await fijarReloj('2026-12-31T23:55:00');
    ana = await sesion('ana@correo.com');
    const r = await retener(ana, t);
    expect(r.body.monto).toBe(85000);
    await fijarReloj('2027-01-01T00:01:00');
    const g = await get(`/retenciones/${r.body.id}`, { token: await sesion('ana@correo.com') });
    expect(g.body.estado).toBe('activa');
    expect(g.body.monto).toBe(85000);
  });

  it('TC-5.1-03 Ofrecer solo pago particular sin convenio en la sede @P3', async () => {
    await sql(`DELETE FROM convenio_eps WHERE especialidad_id = (SELECT id FROM especialidad WHERE nombre = 'Dermatología')`);
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const r = await retener(ana, t);
    const g = await get(`/retenciones/${r.body.id}`, { token: ana });
    expect(JSON.stringify(g.body.coberturas)).toContain(T.pagoParticular);
    expect(JSON.stringify(g.body.coberturas)).not.toContain(T.usarEps);
  });

  it('TC-5.1-06 (API) Liberar el turno al cancelar sin pago en curso: Libre en ≤ 5 s @P3', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const r = await retener(ana, t);
    const t0 = Date.now();
    expect((await del(`/retenciones/${r.body.id}`, { token: ana })).status).toBe(200);
    expect(await estadoTurno(t)).toBe('Libre');
    expect((await retener(await sesion('luis@correo.com'), t)).status).toBe(201);
    expect(Date.now() - t0).toBeLessThanOrEqual(5000);
  });

  it('TC-5.1-07 (API) Sin cancelar durante 3-D Secure: "Estamos procesando tu pago" y retención activa @P3', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const r = await retener(ana, t);
    expect((await pagar(ana, r.body.id, TARJETA.tresDS)).body.estado).toBe('En autenticación');
    const g = await get(`/retenciones/${r.body.id}`, { token: ana });
    expect(g.body).toMatchObject({ puedeCancelar: false, avisoProcesando: 'Estamos procesando tu pago', estado: 'activa' });
    const d = await del(`/retenciones/${r.body.id}`, { token: ana });
    expect(d.status).toBe(409);
    expect((await get(`/retenciones/${r.body.id}`, { token: ana })).body.estado).toBe('activa');
  });

  it('TC-5.1-08 (API) Pasarela no disponible sin liberar la retención (10:05, vence 10:10) @P3', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const r = await retener(ana, t);
    await post('/qa/breaker', { nombre: 'pasarela', abrir: true });
    await fijarReloj('2026-12-15T10:05:00');
    const g = await get(`/retenciones/${r.body.id}`, { token: await sesion('ana@correo.com') });
    expect(g.body.pagoNoDisponible).toBe('El pago no está disponible por ahora. Tu turno sigue apartado hasta las 10:10');
    expect(g.body.estado).toBe('activa');
    await post('/qa/breaker', { nombre: 'pasarela', abrir: false });
  });
});

describe('HU-5.2 Pagar con tarjeta (V7) @inc2', () => {
  beforeEach(async () => {
    await reiniciar();
    await fijarReloj('2026-12-15T10:00:00');
  });
  afterAll(cerrarBd);

  it('TC-5.2-10 Confirmar una sola vez si aprobación y expiración coinciden (20 repeticiones) @P1 @concurrencia', async () => {
    for (let i = 0; i < 20; i++) {
      await reiniciar();
      await fijarReloj('2026-12-15T10:00:00');
      const ana = await sesion('ana@correo.com');
      const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
      const ret = (await retener(ana, t)).body.id;
      await pasarela.control({ pendiente: true });
      await fijarReloj('2026-12-15T10:09:59');
      const p = await pagar(ana, ret, TARJETA.aprobada);
      await pasarela.control({ pendiente: false });
      expect(p.body.estado, `rep ${i}`).toBe('Pendiente');
      const tx = await txDe(p.body.id);
      const marca = (await marcaSimulada()) + 1;
      await Promise.all([fijarReloj('2026-12-15T10:10:00'), pasarela.forzar(tx.id, { estado: 'APPROVED', webhook: true, marcaTiempo: marca })]);
      await procesarTrabajos();
      const citas = await sql(`SELECT estado FROM cita WHERE estado = 'Confirmada'`);
      expect(citas, `rep ${i}`).toHaveLength(1);
      expect(await estadoTurno(t), `rep ${i}`).toBe('Ocupado');
      expect((await sql(`SELECT count(*)::int n FROM retencion WHERE turno_id = $1 AND id <> $2`, [t, ret]))[0].n).toBe(0);
      expect((await sql(`SELECT count(*)::int n FROM reembolso`))[0].n).toBe(0);
    }
  }, 240_000);

  it('TC-5.2-12 Extender la retención durante el desafío más allá de los 10 min @P1', async () => {
    const ana = await sesion('ana@correo.com');
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const ret = (await retener(ana, t)).body.id;
    await fijarReloj('2026-12-15T10:09:30');
    const p = await pagar(ana, ret, TARJETA.tresDS);
    for (const h of ['10:10:00', '10:10:20']) {
      await fijarReloj(`2026-12-15T${h}`);
      expect(await estadoTurno(t), h).toBe('Retenido');
    }
    await fijarReloj('2026-12-15T10:10:40');
    const tx = await txDe(p.body.id);
    await pasarela.desafio(tx.id, 'aprobar', false);
    expect((await post(`/pagos/${p.body.id}/regreso`, {}, { token: ana })).body.estado).toBe('Pendiente');
    expect(await estadoTurno(t)).toBe('Retenido');
    await fijarReloj('2026-12-15T10:10:43');
    await pasarela.forzar(tx.id, { estado: 'APPROVED', webhook: true, marcaTiempo: await marcaSimulada() });
    expect((await citaDe(p.body.id)).estado).toBe('Confirmada');
    expect(await estadoTurno(t)).toBe('Ocupado');
  });

  it('TC-5.2-13 Contar PAR-07 desde el regreso del desafío: En verificación a las 10:10:50 @P1', async () => {
    const ana = await sesion('ana@correo.com');
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const ret = (await retener(ana, t)).body.id;
    await fijarReloj('2026-12-15T10:09:30');
    const p = await pagar(ana, ret, TARJETA.tresDS);
    await fijarReloj('2026-12-15T10:10:40');
    await pasarela.desafio((await txDe(p.body.id)).id, 'aprobar', false);
    expect((await post(`/pagos/${p.body.id}/regreso`, {}, { token: ana })).body.estado).toBe('Pendiente');
    await fijarReloj('2026-12-15T10:10:49');
    expect((await pagoBd(p.body.id)).estado).toBe('Pendiente');
    await fijarReloj('2026-12-15T10:10:50');
    const pg = await pagoBd(p.body.id);
    expect(pg.estado).toBe('En verificación');
    expect((await sql(`SELECT to_char(verificacion_desde AT TIME ZONE 'America/Bogota', 'HH24:MI:SS') h FROM pago WHERE id = $1`, [p.body.id]))[0].h).toBe('10:10:50');
    expect(await estadoTurno(t)).toBe('Libre');
  });

  it('TC-5.2-27 Sin cancelación gratuita al reservar con menos de PAR-10: 11:20 y 10:00 gratuitas, 09:59 no @P1', async () => {
    const [a, b] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-16T11:20', '2026-12-16T10:00']);
    const [d] = await crearTurnos('Peña', 'Sede Norte', 'Dermatología', ['2026-12-16T09:59']);
    const casos: [string, string, string][] = [
      ['ana@correo.com', a, 'Cancelación gratuita hasta el 15/12/2026 a las 11:20'],
      ['luis@correo.com', b, 'Cancelación gratuita hasta el 15/12/2026 a las 10:00'],
      ['marta@correo.com', d, 'Sin cancelación gratuita: el plazo terminó el 15/12/2026 a las 09:59. Si cancelas, no hay reembolso'],
    ];
    for (const [correo, turno, texto] of casos) {
      const tk = await sesion(correo);
      const x = await citaPagada(tk, turno);
      expect((await get(`/citas/${x.citaId}`, { token: tk })).body.cancelacion, correo).toBe(texto);
      expect((await get('/mis-citas', { token: tk })).body.citas[0].cancelacion, correo).toBe(texto);
      expect(await textoPdf(await comprobantePdf(tk, x.citaId)), correo).toContain(`Política de cancelación: ${texto}`);
    }
  });

  it('TC-5.2-28 Indicar el reembolso parcial cuando el plazo pasó y PAR-11 = 33 % (se devuelve el 67 %) @P1', async () => {
    await cambiarParametros({ 'PAR-11': 33 });
    const ana = await sesion('ana@correo.com');
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-15T15:00']);
    const x = await citaPagada(ana, t);
    const texto = 'Sin cancelación gratuita: el plazo terminó el 14/12/2026 a las 15:00. Si cancelas, se devuelve el 67 % de lo pagado';
    expect((await get(`/citas/${x.citaId}`, { token: ana })).body.cancelacion).toBe(texto);
    expect(await textoPdf(await comprobantePdf(ana, x.citaId))).toContain(texto);
    await cambiarParametros({ 'PAR-11': 100 });
  });
});

describe('HU-5.5 Éxitos tardíos, idempotencia, mantenimiento y anulaciones (V7) @inc2', () => {
  beforeEach(async () => {
    await reiniciar();
    await fijarReloj('2026-12-15T10:00:00');
  });
  afterAll(cerrarBd);

  /** Reasigna a Ana una cita creada para Luis (aparece mientras el pago de Ana está en verificación). */
  const citaDeLuisParaAna = async (turno: string) => {
    const x = await citaPagada(await sesion('luis@correo.com'), turno);
    await sql(`UPDATE cita SET paciente_id = (SELECT id FROM usuario WHERE correo = 'ana@correo.com') WHERE id = $1`, [x.citaId]);
  };

  it('TC-5.5-05 Reembolsar si Ana incumple PAR-05 al procesar (máximo, misma hora y misma especialidad) @P1', async () => {
    const variantes: { nombre: string; preparar: () => Promise<void>; mensaje: string }[] = [
      {
        nombre: 'máximo de 3 citas',
        preparar: async () => {
          const ts = await crearTurnos('Núñez', 'Sede Norte', 'Medicina general', ['2026-12-21T09:00', '2026-12-22T09:00', '2026-12-23T09:00']);
          for (const t of ts) await citaDeLuisParaAna(t);
        },
        mensaje: T.tardioMaximo(3, formatoCOP(85000)),
      },
      {
        nombre: 'otra cita a la misma hora',
        preparar: async () => citaDeLuisParaAna((await crearTurnos('Núñez', 'Sede Norte', 'Medicina general', ['2026-12-18T09:00']))[0]),
        mensaje: T.tardioMismaHora(formatoCOP(85000)),
      },
      {
        nombre: 'otra Dermatología ese día',
        preparar: async () => citaDeLuisParaAna((await crearTurnos('Peña', 'Sede Norte', 'Dermatología', ['2026-12-18T11:00']))[0]),
        mensaje: T.tardioMismaEspecialidad('Dermatología', formatoCOP(85000)),
      },
    ];
    for (const v of variantes) {
      await reiniciar();
      await fijarReloj('2026-12-15T10:00:00');
      const ana = await sesion('ana@correo.com');
      const [t] = await crearTurnos('Ortiz', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
      const { pagoId, tx } = await enVerificacion(ana, t);
      await v.preparar();
      await pasarela.forzar(tx.id, { estado: 'APPROVED', webhook: true, marcaTiempo: await marcaSimulada() });
      expect((await pagoBd(pagoId)).mensaje, v.nombre).toBe(v.mensaje);
      expect((await sql(`SELECT monto FROM reembolso WHERE pago_id = $1`, [pagoId]))[0]?.monto, v.nombre).toBe(85000);
    }
  }, 120_000);

  it('TC-5.5-07 Validar la antelación del turno al procesar el éxito tardío (11:30 y 11:20 sí; 11:15 y 10:15 no) @P1', async () => {
    await fijarReloj('2026-12-15T10:10:00');
    const horasTurno = ['11:30', '11:20', '11:15', '10:15'];
    const turnos: string[] = [];
    for (const [i, m] of ['Núñez', 'Ortiz', 'Peña', 'Úsuga'].entries()) turnos.push(...(await crearTurnos(m, 'Sede Norte', 'Dermatología', [`2026-12-18T0${8 + i}:00`])));
    const tks = await pacientesDePrueba('tardio', ['+573008880001', '+573008880002', '+573008880003', '+573008880004']);
    const pagos = await Promise.all(turnos.map((t, i) => enVerificacion(tks[i], t, '2026-12-15T10:10:05')));
    for (const [i, h] of horasTurno.entries())
      await sql(`UPDATE turno SET inicio = ('2026-12-15T${h}'::timestamp AT TIME ZONE 'America/Bogota'), fin = ('2026-12-15T${h}'::timestamp AT TIME ZONE 'America/Bogota') + interval '20 min' WHERE id = $1`, [turnos[i]]);
    await fijarReloj('2026-12-15T10:20:00');
    for (const p of pagos) await pasarela.forzar(p.tx.id, { estado: 'APPROVED', webhook: true, marcaTiempo: await marcaSimulada() });
    const estados = await Promise.all(pagos.map(async (p) => (await citaDe(p.pagoId)).estado));
    expect(estados).toEqual(['Confirmada', 'Confirmada', 'Expirada', 'Expirada']);
    expect((await pagoBd(pagos[2].pagoId)).mensaje).toBe(T.tardioMuyCerca(formatoCOP(85000)));
    expect((await sql(`SELECT count(*)::int n FROM reembolso WHERE pago_id = ANY($1)`, [[pagos[2].pagoId, pagos[3].pagoId]]))[0].n).toBe(2);
  }, 60_000);

  it('TC-5.5-13 Resolver por consulta un reintento legítimo de 6 min, sin alerta de seguridad @P1', async () => {
    const ana = await sesion('ana@correo.com');
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const { pagoId, tx } = await enVerificacion(ana, t);
    await pasarela.forzar(tx.id, { estado: 'APPROVED' });
    const r = await webhook(evento('evt_v7_13', tx), await marcaSimulada(-360));
    expect(r.body.resultado).toBe('descartado');
    expect((await citaDe(pagoId)).estado).toBe('Confirmada');
    expect((await sql(`SELECT count(*)::int n FROM alerta WHERE tipo = 'seguridad_webhook'`))[0].n).toBe(0);
  }, 30_000);

  it('TC-5.5-15 Mantener idempotencia entre webhook y consulta periódica (20 repeticiones) @P1 @concurrencia', async () => {
    const turnos = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', Array.from({ length: 20 }, (_, i) => `2026-12-${String(16 + Math.floor(i / 8)).padStart(2, '0')}T${String(8 + (i % 8)).padStart(2, '0')}:00`));
    const tks = await pacientesDePrueba('idem', turnos.map((_, i) => `+5730099900${String(i).padStart(2, '0')}`));
    const pagos = await Promise.all(turnos.map((t, i) => enVerificacion(tks[i], t)));
    await fijarReloj('2026-12-15T10:00:50');
    for (const p of pagos) await pasarela.forzar(p.tx.id, { estado: 'APPROVED' });
    const marca = (await marcaSimulada()) + 10;
    await Promise.all([fijarReloj('2026-12-15T10:01:10'), ...pagos.map((p, i) => webhook(evento(`evt_idem_${i}`, p.tx), marca))]);
    await procesarTrabajos();
    for (const p of pagos) {
      expect((await citaDe(p.pagoId)).estado).toBe('Confirmada');
      expect((await pagoBd(p.pagoId)).historial.filter((h: any) => h.a === 'Aprobado')).toHaveLength(1);
    }
    expect((await sql(`SELECT count(*)::int n FROM cita WHERE estado = 'Confirmada'`))[0].n).toBe(20);
    expect((await sql(`SELECT count(*)::int n FROM trabajo WHERE tipo = 'comprobante.enviar'`))[0].n).toBe(20);
  }, 120_000);

  it('TC-5.5-17 Pausar la ventana de 30 min durante el mantenimiento: se evalúa de 04:00 a 04:20 y confirma @P1', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-20T07:00']);
    await fijarReloj('2026-12-19T23:49:50');
    const ana = await sesion('ana@correo.com');
    const { pagoId, tx } = await enVerificacion(ana, t, '2026-12-19T23:50:00');
    await fijarReloj('2026-12-20T01:00:00');
    await pasarela.forzar(tx.id, { estado: 'APPROVED' });
    await fijarReloj('2026-12-20T03:59:00');
    expect((await pagoBd(pagoId)).estado).toBe('En verificación');
    await fijarReloj('2026-12-20T04:05:00');
    expect((await pagoBd(pagoId)).estado).toBe('Aprobado');
    expect((await citaDe(pagoId)).estado).toBe('Confirmada');
  }, 40_000);

  it('TC-5.5-18 Resolver en la consulta de las 02:00 un pago de madrugada (reembolso fuera de ventana) @P1', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-23T09:00']);
    await fijarReloj('2026-12-21T00:00:50');
    const ana = await sesion('ana@correo.com');
    const { pagoId, tx } = await enVerificacion(ana, t, '2026-12-21T00:01:00');
    await fijarReloj('2026-12-21T00:45:00');
    await pasarela.forzar(tx.id, { estado: 'APPROVED' });
    await fijarReloj('2026-12-21T01:59:00');
    expect((await pagoBd(pagoId)).estado).toBe('En verificación');
    await fijarReloj('2026-12-21T02:00:30');
    expect((await pagoBd(pagoId)).mensaje).toBe(T.tardioFueraVentana(formatoCOP(85000)));
    await fijarReloj('2026-12-22T00:02:00');
    expect((await sql(`SELECT count(*)::int n FROM pago WHERE estado = 'En verificación'`))[0].n).toBe(0);
  }, 40_000);

  it('TC-5.5-19 Ejecutar a las 04:00 la conciliación del domingo con el reporte completo del 19/12 @P1', async () => {
    await fijarReloj('2026-12-19T01:59:00');
    await sql(`DELETE FROM trabajo WHERE tipo = 'conciliacion.diaria'`);
    await sql(`INSERT INTO trabajo (tipo, ejecutar_en, payload, clave_unica) VALUES ('conciliacion.diaria', '2026-12-19 02:00-05', '{}', 'conc-v7-19')`);
    await fijarReloj('2026-12-19T02:00:30');
    const [sig] = await sql(`SELECT to_char(ejecutar_en AT TIME ZONE 'America/Bogota', 'DD/MM HH24:MI') h FROM trabajo WHERE tipo = 'conciliacion.diaria' AND estado = 'pendiente'`);
    expect(sig.h).toBe('20/12 04:00');
    await pasarela.agregarReporte({ referencia: 'PG-V7-19', monto: 85000, fecha: '2026-12-19' });
    await fijarReloj('2026-12-20T03:59:00');
    expect(await sql(`SELECT 1 FROM conciliacion WHERE fecha_reporte = '2026-12-19'`)).toHaveLength(0);
    await fijarReloj('2026-12-20T04:00:30');
    const [c] = await sql(`SELECT tipo, to_char(creado_en AT TIME ZONE 'America/Bogota', 'HH24:MI') h FROM conciliacion WHERE fecha_reporte = '2026-12-19' AND referencia = 'PG-V7-19'`);
    expect(c).toEqual({ tipo: 'Cobro sin pago registrado', h: '04:00' });
  });

  /** Retención 10:00, pago 3-D Secure 10:09:30 cuyo desafío vence: Anulado y retención Expirada a las 10:14:30. */
  async function anuladoTrasVencer() {
    const ana = await sesion('ana@correo.com');
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-16T09:00']);
    const ret = (await retener(ana, t)).body.id;
    await fijarReloj('2026-12-15T10:09:30');
    const p = await pagar(ana, ret, TARJETA.tresDS);
    await fijarReloj('2026-12-15T10:14:30');
    expect((await pagoBd(p.body.id)).estado).toBe('Anulado');
    expect(await estadoTurno(t)).toBe('Libre');
    return { pagoId: p.body.id as string, turno: t };
  }

  it('TC-5.5-23 Contar la ventana de 30 min desde la anulación (10:44:29 confirma; 10:44:30 reembolsa) @P1', async () => {
    const a = await anuladoTrasVencer();
    await fijarReloj('2026-12-15T10:44:29');
    await pasarela.forzar((await txDe(a.pagoId)).id, { estado: 'APPROVED', webhook: true, marcaTiempo: await marcaSimulada() });
    expect((await citaDe(a.pagoId)).estado).toBe('Confirmada');
    await reiniciar();
    await fijarReloj('2026-12-15T10:00:00');
    const b = await anuladoTrasVencer();
    await fijarReloj('2026-12-15T10:44:30');
    await pasarela.forzar((await txDe(b.pagoId)).id, { estado: 'APPROVED', webhook: true, marcaTiempo: await marcaSimulada() });
    expect((await sql(`SELECT monto FROM reembolso WHERE pago_id = $1`, [b.pagoId]))[0].monto).toBe(85000);
    const h = await get('/mis-citas?pestana=historial', { token: await sesion('ana@correo.com') });
    expect(h.body.citas[0].estadoVisible).toBe(T.pagoDevuelto);
  });

  it('TC-5.5-25 Resolver una sola vez la anulación y el regreso aprobado en el mismo instante @P1 @concurrencia', async () => {
    const ana = await sesion('ana@correo.com');
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const ret = (await retener(ana, t)).body.id;
    await fijarReloj('2026-12-15T10:02:00');
    const p = await pagar(ana, ret, TARJETA.tresDS);
    await fijarReloj('2026-12-15T10:06:59');
    await pasarela.desafio((await txDe(p.body.id)).id, 'aprobar', true);
    await Promise.all([fijarReloj('2026-12-15T10:07:00'), post(`/pagos/${p.body.id}/regreso`, {}, { token: ana })]);
    await procesarTrabajos();
    expect((await sql(`SELECT count(*)::int n FROM cita WHERE estado = 'Confirmada'`))[0].n).toBe(1);
    expect((await citaDe(p.body.id)).estado).toBe('Confirmada');
    expect((await sql(`SELECT count(*)::int n FROM reembolso`))[0].n).toBe(0);
    expect((await pasarela.transacciones()).filter((x) => x.estado === 'APPROVED')).toHaveLength(1);
  });

  it('TC-5.5-26 Webhook de cobro de un intento anulado: 40 s se aplica; 6 min se consulta y se mide @P1', async () => {
    const preparar = async () => {
      const ana = await sesion('ana@correo.com');
      const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
      const ret = (await retener(ana, t)).body.id;
      await fijarReloj('2026-12-15T10:02:00');
      const p = await pagar(ana, ret, TARJETA.tresDS);
      await fijarReloj('2026-12-15T10:07:00');
      expect((await pagoBd(p.body.id)).estado).toBe('Anulado');
      return { pagoId: p.body.id as string, tx: await txDe(p.body.id) };
    };
    const a = await preparar();
    await fijarReloj('2026-12-15T10:07:40');
    const r1 = await webhook(evento('evt_v7_26a', { ...a.tx, estado: 'APPROVED' }), await marcaSimulada(-40));
    expect(r1.body.resultado).toBe('aplicado');
    expect((await citaDe(a.pagoId)).estado).toBe('Confirmada');
    await reiniciar();
    await fijarReloj('2026-12-15T10:00:00');
    const b = await preparar();
    await fijarReloj('2026-12-15T10:13:00');
    const r2 = await webhook(evento('evt_v7_26b', { ...b.tx, estado: 'APPROVED' }), await marcaSimulada(-360));
    expect(r2.body.resultado).toBe('descartado');
    expect((await pagoBd(b.pagoId)).estado).toBe('Anulado');
    expect((await sql(`SELECT count(*)::int n FROM monitoreo WHERE tipo = 'webhook tardío'`))[0].n).toBe(1);
  });
});
