import { createHmac } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { formatoCOP, msg, T } from '@medireserva/mensajes';
import {
  API,
  cerrarBd,
  correosPara,
  crearTurnos,
  fijarReloj,
  get,
  idUsuario,
  marcaSimulada,
  pagar,
  pasarela,
  post,
  procesarTrabajos,
  reiniciar,
  retener,
  sesion,
  sql,
  TARJETA,
} from '../../soporte/cliente';

const SECRETO = process.env.SECRETO_WEBHOOK_PASARELA ?? 'secreto-de-prueba-solo-qa';
const estadoTurno = async (id: string) => (await sql(`SELECT estado FROM turno WHERE id = $1`, [id]))[0].estado as string;
const txDe = async (pagoId: string) => (await pasarela.transacciones()).find((t) => t.referencia === `REF-${pagoId}`);
const pagoBd = async (id: string) => (await sql(`SELECT * FROM pago WHERE id = $1`, [id]))[0];
const citaDe = async (pagoId: string) => (await sql(`SELECT c.* FROM cita c JOIN pago p ON p.cita_id = c.id WHERE p.id = $1`, [pagoId]))[0];

async function webhook(evento: object, marca: number, alterar = false) {
  let firma = createHmac('sha256', SECRETO).update(`${marca}.${JSON.stringify(evento)}`).digest('hex');
  if (alterar) firma = firma.replace(/^./, (c) => (c === 'a' ? 'b' : 'a'));
  const r = await fetch(`${API}/pasarela/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-firma': firma, 'x-marca-tiempo': String(marca) }, body: JSON.stringify(evento) });
  return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
}
const evento = (id: string, tx: any, estado = 'APPROVED') => ({ id, tipo: 'transaction.updated', datos: { id: tx.id, referencia: tx.referencia, estado, monto: tx.monto } });

/** Ana paga a las 10:03:00 sin respuesta de la pasarela: En verificación desde las 10:03:10 (unos 10 s reales). */
async function anaEnVerificacion(turnoHora = '2026-12-18T09:00') {
  await fijarReloj('2026-12-15T10:00:00');
  const ana = await sesion('ana@correo.com');
  const [turno] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', [turnoHora]);
  const ret = (await retener(ana, turno)).body.id;
  await pasarela.control({ sinRespuesta: true });
  await fijarReloj('2026-12-15T10:03:00');
  const p = await pagar(ana, ret, TARJETA.aprobada);
  expect(p.body.estado).toBe('En verificación');
  await pasarela.control({ sinRespuesta: false });
  return { ana, turno, ret, pagoId: p.body.id as string, tx: await txDe(p.body.id) };
}

describe('HU-5.4 y HU-5.5 Fallos de la pasarela, éxitos tardíos y conciliación @inc2', () => {
  beforeEach(reiniciar);
  afterAll(cerrarBd);

  it('TC-5.4-05 Respuesta en 9,9 s confirma sin pasar por verificación @P2', async () => {
    await fijarReloj('2026-12-15T10:00:00');
    const ana = await sesion('ana@correo.com');
    const [turno] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const ret = (await retener(ana, turno)).body.id;
    await pasarela.control({ demoraMs: 9900 });
    const p = await pagar(ana, ret, TARJETA.aprobada);
    expect(p.body.estado).toBe('Aprobado');
    const h = (await pagoBd(p.body.id)).historial.map((x: any) => x.a);
    expect(h).not.toContain('En verificación');
  }, 30_000);

  it('TC-5.4-06 Historial En autenticación → Pendiente → Aprobado @P2', async () => {
    await fijarReloj('2026-12-15T10:00:00');
    const ana = await sesion('ana@correo.com');
    const [turno] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const ret = (await retener(ana, turno)).body.id;
    await fijarReloj('2026-12-15T10:05:00');
    const p = await pagar(ana, ret, TARJETA.tresDS);
    const tx = await txDe(p.body.id);
    await fijarReloj('2026-12-15T10:06:30');
    await pasarela.desafio(tx.id, 'aprobar', false);
    expect((await post(`/pagos/${p.body.id}/regreso`, {}, { token: ana })).body.estado).toBe('Pendiente');
    await fijarReloj('2026-12-15T10:06:35');
    await pasarela.forzar(tx.id, { estado: 'APPROVED', webhook: true, marcaTiempo: await marcaSimulada() });
    const pg = await pagoBd(p.body.id);
    expect(pg.historial.map((x: any) => x.a)).toEqual(['En autenticación', 'Pendiente', 'Aprobado']);
    expect((await citaDe(p.body.id)).estado).toBe('Confirmada');
  });

  it('TC-5.4-09 Con la pasarela caída la retención vence a su hora, no antes @P2', async () => {
    await fijarReloj('2026-12-15T10:00:00');
    const ana = await sesion('ana@correo.com');
    const [turno] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const ret = (await retener(ana, turno)).body.id;
    await post('/qa/breaker', { nombre: 'pasarela', abrir: true });
    await fijarReloj('2026-12-15T10:05:00');
    const r = await get(`/retenciones/${ret}`, { token: ana });
    expect(r.body.estado).toBe('activa');
    expect(r.body.pagoNoDisponible).toBe('El pago no está disponible por ahora. Tu turno sigue apartado hasta las 10:10');
    expect((await pagar(ana, ret, TARJETA.aprobada)).status).toBe(409);
    await fijarReloj('2026-12-15T10:09:59');
    expect((await get(`/retenciones/${ret}`, { token: ana })).body.estado).toBe('activa');
    await fijarReloj('2026-12-15T10:10:00');
    expect((await get(`/retenciones/${ret}`, { token: ana })).body.estado).toBe('expirada');
  });

  it('TC-5.4-01 (API) Sin respuesta: correo de verificación y retención bloqueada @P1', async () => {
    const { ana } = await anaEnVerificacion();
    await procesarTrabajos();
    const correos = await correosPara('ana@correo.com');
    expect(correos.some((c) => c.Text.includes(T.sinRespuestaBanco(30)))).toBe(true);
    const [otro] = await crearTurnos('Ortiz', 'Sede Norte', 'Dermatología', ['2026-12-21T09:00']);
    await fijarReloj('2026-12-15T10:04:00');
    expect((await retener(ana, otro)).status).toBe(409);
  }, 30_000);

  it('TC-5.5-01 Aprobación durante la ventana confirma con la consulta del minuto @P1', async () => {
    const { ana, turno, pagoId, tx } = await anaEnVerificacion();
    await fijarReloj('2026-12-15T10:07:10');
    await pasarela.forzar(tx.id, { estado: 'APPROVED' });
    await fijarReloj('2026-12-15T10:08:10');
    expect((await citaDe(pagoId)).estado).toBe('Confirmada');
    expect(await estadoTurno(turno)).toBe('Ocupado');
    const [otro] = await crearTurnos('Ortiz', 'Sede Norte', 'Dermatología', ['2026-12-21T09:00']);
    expect((await retener(ana, otro)).status).toBe(201);
  }, 30_000);

  it('TC-5.5-02 Turno confirmado por otro durante la verificación: reembolso y aviso @P1', async () => {
    const { turno, pagoId, tx } = await anaEnVerificacion();
    const luis = await sesion('luis@correo.com');
    const rl = (await retener(luis, turno)).body.id;
    expect((await pagar(luis, rl, TARJETA.aprobada)).body.estado).toBe('Aprobado');
    await pasarela.forzar(tx.id, { estado: 'APPROVED', webhook: true, marcaTiempo: await marcaSimulada() });
    expect((await citaDe(pagoId)).estado).toBe('Expirada');
    const [re] = await sql(`SELECT monto, estado FROM reembolso WHERE pago_id = $1`, [pagoId]);
    expect(re.monto).toBe(85000);
    expect((await pagoBd(pagoId)).mensaje).toBe(T.tardioOcupado(formatoCOP(85000)));
  }, 30_000);

  it('TC-5.5-03 Turno retenido por otro: reembolso y la retención ajena se respeta @P1', async () => {
    const { turno, pagoId, tx } = await anaEnVerificacion();
    const luis = await sesion('luis@correo.com');
    const rl = (await retener(luis, turno)).body.id;
    await pasarela.forzar(tx.id, { estado: 'APPROVED', webhook: true, marcaTiempo: await marcaSimulada() });
    expect((await pagoBd(pagoId)).mensaje).toBe(T.tardioRetenido(formatoCOP(85000)));
    expect((await get(`/retenciones/${rl}`, { token: luis })).body.estado).toBe('activa');
  }, 30_000);

  it('TC-5.5-04 Turno bloqueado por el médico: reembolso @P1', async () => {
    const { turno, pagoId, tx } = await anaEnVerificacion();
    await sql(`UPDATE turno SET estado = 'Bloqueado' WHERE id = $1`, [turno]);
    await pasarela.forzar(tx.id, { estado: 'APPROVED', webhook: true, marcaTiempo: await marcaSimulada() });
    expect((await pagoBd(pagoId)).mensaje).toBe('El turno ya no está disponible. Te devolveremos 85.000 COP');
  }, 30_000);

  it('TC-5.5-06 Paciente suspendida: reembolso con el mensaje de suspensión @P2', async () => {
    const { pagoId, tx } = await anaEnVerificacion();
    await sql(`INSERT INTO suspension (id, usuario_id, hasta, motivo, creado_en) VALUES (gen_random_uuid(), $1, '2027-01-10', 'Inasistencias', now())`, [await idUsuario('ana@correo.com')]);
    await pasarela.forzar(tx.id, { estado: 'APPROVED', webhook: true, marcaTiempo: await marcaSimulada() });
    expect((await pagoBd(pagoId)).mensaje).toBe('Tu reserva en línea está suspendida. Te devolveremos 85.000 COP');
  }, 30_000);

  it('TC-5.5-08 Rechazo informado durante la verificación: sin cobro y fuera de Mis citas @P2', async () => {
    const { ana, pagoId, tx } = await anaEnVerificacion();
    await pasarela.forzar(tx.id, { estado: 'DECLINED', webhook: true, marcaTiempo: await marcaSimulada() });
    expect((await pagoBd(pagoId)).estado).toBe('Rechazado');
    expect((await citaDe(pagoId)).estado).toBe('Expirada');
    expect((await sql(`SELECT count(*)::int n FROM reembolso`))[0].n).toBe(0);
    const lista = await get('/mis-citas?pestana=historial', { token: ana });
    expect(JSON.stringify(lista.body)).not.toContain((await citaDe(pagoId)).codigo);
  }, 30_000);

  it('TC-5.5-09 Aprobación después de la ventana: reembolso del 100 % en la corrida de las 14:00 @P1', async () => {
    const { pagoId, tx } = await anaEnVerificacion();
    await fijarReloj('2026-12-15T10:33:11');
    await pasarela.forzar(tx.id, { estado: 'APPROVED' });
    await fijarReloj('2026-12-15T13:59:59');
    expect((await pagoBd(pagoId)).estado).toBe('En verificación');
    await fijarReloj('2026-12-15T14:00:00');
    expect((await pagoBd(pagoId)).mensaje).toBe('Recibimos tu pago tarde y no pudimos mantener el turno. Te devolveremos 85.000 COP');
    expect((await citaDe(pagoId)).estado).toBe('Expirada');
  }, 30_000);

  it('TC-5.5-10 Webhook con firma alterada: 401, sin cambios y alerta @P1', async () => {
    const { pagoId, tx } = await anaEnVerificacion();
    const r = await webhook(evento('evt_001', tx), await marcaSimulada(), true);
    expect(r.status).toBe(401);
    expect((await pagoBd(pagoId)).estado).toBe('En verificación');
    expect((await sql(`SELECT count(*)::int n FROM alerta WHERE tipo = 'seguridad_webhook'`))[0].n).toBe(1);
  }, 30_000);

  it('TC-5.5-11 El mismo evento dos veces se aplica una sola vez @P1 @concurrencia', async () => {
    const { pagoId, tx } = await anaEnVerificacion();
    const m = await marcaSimulada();
    const a = await webhook(evento('evt_002', tx), m);
    const b = await webhook(evento('evt_002', tx), m);
    expect(a.body.resultado).toBe('aplicado');
    expect(b.status).toBe(200);
    expect(b.body.resultado).toBe('duplicado');
    expect((await citaDe(pagoId)).estado).toBe('Confirmada');
    expect((await sql(`SELECT count(*)::int n FROM trabajo WHERE tipo = 'comprobante.enviar'`))[0].n).toBe(1);
  }, 30_000);

  it('TC-5.5-12 Webhook de 4 min 59 s se aplica; de 5 min 01 s se descarta y se consulta @P1', async () => {
    const { pagoId, tx } = await anaEnVerificacion();
    const a = await webhook(evento('evt_003', tx), await marcaSimulada(-299));
    expect(a.body.resultado).toBe('aplicado');
    expect((await pagoBd(pagoId)).estado).toBe('Aprobado');
    await reiniciar();
    const b2 = await anaEnVerificacion();
    const consultasAntes = ((await (await fetch(`${process.env.SIMULADORES_URL ?? 'http://localhost:4100'}/control/pasarela/consultas`)).json()) as any[]).length;
    const b = await webhook(evento('evt_004', b2.tx), await marcaSimulada(-301));
    expect(b.body.resultado).toBe('descartado');
    const consultas = ((await (await fetch(`${process.env.SIMULADORES_URL ?? 'http://localhost:4100'}/control/pasarela/consultas`)).json()) as any[]).length;
    expect(consultas).toBe(consultasAntes + 1);
    expect((await sql(`SELECT count(*)::int n FROM monitoreo WHERE tipo = 'webhook tardío'`))[0].n).toBe(1);
    expect((await sql(`SELECT count(*)::int n FROM alerta WHERE tipo = 'seguridad_webhook'`))[0].n).toBe(0);
  }, 45_000);

  it('TC-5.5-14 Reenvío de un webhook de hace 26 h sobre un pago ya procesado: sin cambios @P2', async () => {
    await fijarReloj('2026-12-15T10:00:00');
    const ana = await sesion('ana@correo.com');
    const [turno] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const ret = (await retener(ana, turno)).body.id;
    const p = await pagar(ana, ret, TARJETA.aprobada);
    const tx = await txDe(p.body.id);
    const r = await webhook(evento('evt_005', tx), await marcaSimulada(-26 * 3600));
    expect(r.body.resultado).toBe('descartado');
    expect((await pagoBd(p.body.id)).estado).toBe('Aprobado');
    expect((await sql(`SELECT count(*)::int n FROM cita`))[0].n).toBe(1);
  });

  it('TC-5.5-16 Conciliación: cobro aprobado registrado como Rechazado genera reembolso y alerta @P1', async () => {
    await fijarReloj('2026-12-15T10:00:00');
    const ana = await sesion('ana@correo.com');
    const [turno] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const ret = (await retener(ana, turno)).body.id;
    const p = await pagar(ana, ret, TARJETA.fondos);
    const tx = await txDe(p.body.id);
    await sql(`UPDATE pago SET referencia = 'PG-889', enviado_en = '2026-12-14 15:00-05' WHERE id = $1`, [p.body.id]);
    await pasarela.agregarReporte({ referencia: 'PG-889', monto: 85000, fecha: '2026-12-14' });
    void tx;
    await sql(`INSERT INTO trabajo (tipo, ejecutar_en, payload, clave_unica) VALUES ('conciliacion.diaria', '2026-12-15 02:00-05', '{}', 'conc-prueba-15')`);
    await procesarTrabajos();
    const [c] = await sql(`SELECT tipo FROM conciliacion WHERE referencia = 'PG-889'`);
    expect(c.tipo).toBe('Cobro sin cita');
    expect((await sql(`SELECT count(*)::int n FROM reembolso WHERE pago_id = $1`, [p.body.id]))[0].n).toBe(1);
    expect((await sql(`SELECT count(*)::int n FROM alerta WHERE tipo = 'conciliacion' AND clave = 'PG-889'`))[0].n).toBe(1);
  });

  it('TC-5.5-20 Reembolso con la pasarela fallando: pendiente, reintento a 1 h y aviso @P1', async () => {
    const { turno, pagoId, tx } = await anaEnVerificacion();
    await pasarela.control({ reembolsoFalla: true });
    await sql(`UPDATE turno SET estado = 'Bloqueado' WHERE id = $1`, [turno]);
    await pasarela.forzar(tx.id, { estado: 'APPROVED', webhook: true, marcaTiempo: await marcaSimulada() });
    await procesarTrabajos();
    expect((await pagoBd(pagoId)).estado).toBe('Reembolso pendiente');
    const [re] = await sql(`SELECT intentos, to_char(proxima_ejecucion AT TIME ZONE 'America/Bogota', 'HH24:MI') h FROM reembolso WHERE pago_id = $1`, [pagoId]);
    expect(re.intentos).toBe(1);
    expect(re.h).toBe('11:03');
    const correos = await correosPara('ana@correo.com', 3);
    expect(correos.some((c) => c.Text.includes('Estamos procesando la devolución de 85.000 COP. Te avisaremos cuando se complete'))).toBe(true);
  }, 30_000);

  it('TC-5.5-21 Cobro de un intento anulado con la retención vigente confirma la cita (S-101) @P1', async () => {
    await fijarReloj('2026-12-15T10:00:00');
    const ana = await sesion('ana@correo.com');
    const [turno] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const ret = (await retener(ana, turno)).body.id;
    await fijarReloj('2026-12-15T10:02:00');
    const p = await pagar(ana, ret, TARJETA.tresDS);
    await fijarReloj('2026-12-15T10:07:00');
    expect((await pagoBd(p.body.id)).estado).toBe('Anulado');
    await fijarReloj('2026-12-15T10:07:40');
    const tx = await txDe(p.body.id);
    await pasarela.forzar(tx.id, { estado: 'APPROVED', webhook: true, marcaTiempo: await marcaSimulada() });
    expect((await pagoBd(p.body.id)).estado).toBe('Aprobado');
    expect((await citaDe(p.body.id)).estado).toBe('Confirmada');
    expect((await sql(`SELECT count(*)::int n FROM reembolso`))[0].n).toBe(0);
  });

  it('TC-5.5-22 Cobro duplicado de un intento anulado: reembolso del 100 % con MSG-28 @P1', async () => {
    await fijarReloj('2026-12-15T10:00:00');
    const ana = await sesion('ana@correo.com');
    const [turno] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const ret = (await retener(ana, turno)).body.id;
    await fijarReloj('2026-12-15T10:02:00');
    const p = await pagar(ana, ret, TARJETA.tresDS);
    await fijarReloj('2026-12-15T10:08:00');
    const ok = await pagar(ana, ret, TARJETA.aprobada);
    expect(ok.body.estado).toBe('Aprobado');
    await fijarReloj('2026-12-15T10:09:00');
    await pasarela.forzar((await txDe(p.body.id)).id, { estado: 'APPROVED', webhook: true, marcaTiempo: await marcaSimulada() });
    expect((await pagoBd(p.body.id)).mensaje).toBe(msg('MSG-28', { monto: '85.000' }));
    expect((await citaDe(ok.body.id)).estado).toBe('Confirmada');
    expect((await sql(`SELECT monto FROM reembolso WHERE pago_id = $1`, [p.body.id]))[0].monto).toBe(85000);
  });

  it('TC-5.5-24 Cobro de un intento anulado con la retención vencida y el turno retenido por otro @P1', async () => {
    await fijarReloj('2026-12-15T10:00:00');
    const ana = await sesion('ana@correo.com');
    const [turno] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const ret = (await retener(ana, turno)).body.id;
    await fijarReloj('2026-12-15T10:09:30');
    const p = await pagar(ana, ret, TARJETA.tresDS);
    await fijarReloj('2026-12-15T10:14:30');
    expect((await pagoBd(p.body.id)).estado).toBe('Anulado');
    await fijarReloj('2026-12-15T10:20:00');
    const luis = await sesion('luis@correo.com');
    const rl = (await retener(luis, turno)).body.id;
    await fijarReloj('2026-12-15T10:25:00');
    await pasarela.forzar((await txDe(p.body.id)).id, { estado: 'APPROVED', webhook: true, marcaTiempo: await marcaSimulada() });
    expect((await sql(`SELECT monto FROM reembolso WHERE pago_id = $1`, [p.body.id]))[0].monto).toBe(85000);
    expect((await get(`/retenciones/${rl}`, { token: luis })).body.estado).toBe('activa');
  });
});
