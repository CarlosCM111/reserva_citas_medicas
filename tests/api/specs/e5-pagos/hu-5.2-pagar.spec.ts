import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { msg, T } from '@medireserva/mensajes';
import { cambiarParametros, cerrarBd, crearTurnos, fijarReloj, get, pagar, pasarela, post, reiniciar, retener, sesion, sql, TARJETA, tokenTarjeta } from '../../soporte/cliente';

const estadoTurno = async (id: string) => (await sql(`SELECT estado FROM turno WHERE id = $1`, [id]))[0].estado as string;
const txDe = async (pagoId: string) => (await pasarela.transacciones()).find((t) => t.referencia === `REF-${pagoId}`);
const retencion = (tk: string, id: string) => get(`/retenciones/${id}`, { token: tk });
const regreso = (tk: string, pagoId: string) => post(`/pagos/${pagoId}/regreso`, {}, { token: tk });

describe('HU-5.2 Pagar con tarjeta @inc2', () => {
  let ana: string;
  let turno: string;
  let ret: string;
  beforeEach(async () => {
    await reiniciar();
    await fijarReloj('2026-12-15T10:00:00');
    ana = await sesion('ana@correo.com');
    [turno] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00', '2026-12-18T09:20', '2026-12-18T09:40', '2026-12-18T10:00']);
    ret = (await retener(ana, turno)).body.id;
  });
  afterAll(cerrarBd);

  it('Pago aprobado: cita Confirmada con código, turno Ocupado y solo datos no sensibles en BD (apoyo de TC-5.2-01) @P1', async () => {
    const p = await pagar(ana, ret, TARJETA.aprobada);
    expect(p.status).toBe(200);
    expect(p.body.estado).toBe('Aprobado');
    expect(p.body.cita).toBe('MR-2026-000123');
    expect(await estadoTurno(turno)).toBe('Ocupado');
    const [fila] = await sql(`SELECT monto, ultimos4, franquicia, estado, referencia, token FROM pago`);
    expect(fila).toMatchObject({ monto: 85000, ultimos4: '1111', franquicia: 'VISA', estado: 'Aprobado' });
    expect(fila.token).toBeNull();
  });

  it('TC-5.2-03 El tercer rechazo libera el turno y el cuarto intento no llega a la pasarela @P1', async () => {
    for (let i = 1; i <= 2; i++) {
      const r = await pagar(ana, ret, TARJETA.fondos);
      expect(r.body.mensaje).toBe(T.bancoRechazo);
      expect(r.body.intentosRestantes).toBe(3 - i);
    }
    const tercero = await pagar(ana, ret, TARJETA.fondos);
    expect(tercero.body.mensaje).toBe('No pudimos procesar tu pago. El turno se liberó');
    expect((await retencion(ana, ret)).body.estado).toBe('expirada');
    expect(await estadoTurno(turno)).toBe('Libre');
    const antes = (await pasarela.estado()).creadas;
    const cuarto = await pagar(ana, ret, TARJETA.aprobada);
    expect(cuarto.status).toBe(409);
    expect((await pasarela.estado()).creadas).toBe(antes);
  });

  it('TC-5.2-04 Dos envíos del mismo intento en 150 ms: un solo cobro @P1 @concurrencia', async () => {
    await pasarela.control({ demoraMs: 400 });
    const tk = await tokenTarjeta(TARJETA.aprobada);
    const a = post(`/retenciones/${ret}/pagos`, { token: tk, llave: 'intento-ana-0001' }, { token: ana });
    await new Promise((r) => setTimeout(r, 150));
    const b = post(`/retenciones/${ret}/pagos`, { token: tk, llave: 'intento-ana-0001' }, { token: ana });
    const [ra, rb] = await Promise.all([a, b]);
    expect([ra.status, rb.status].every((s) => s === 200 || s === 409)).toBe(true);
    await new Promise((r) => setTimeout(r, 600));
    expect((await pasarela.estado()).creadas).toBe(1);
    expect((await sql(`SELECT count(*)::int n FROM pago`))[0].n).toBe(1);
    expect((await sql(`SELECT count(*)::int n FROM cita WHERE estado = 'Confirmada'`))[0].n).toBe(1);
  });

  it('TC-5.2-05 El monto y el turno enviados por el cliente se ignoran @P1', async () => {
    const [otro] = await sql(`SELECT id FROM turno WHERE id <> $1 LIMIT 1`, [turno]);
    const p = await pagar(ana, ret, TARJETA.aprobada, undefined, { monto: 1000, turno_id: otro.id, turnoId: otro.id });
    expect(p.body.monto).toBe(85000);
    const tx = await txDe(p.body.id);
    expect(tx.monto).toBe(85000);
    expect(await estadoTurno(otro.id)).toBe('Libre');
    expect(await estadoTurno(turno)).toBe('Ocupado');
  });

  it('TC-5.2-06 Aprobación justo antes del vencimiento confirma la cita @P1', async () => {
    await fijarReloj('2026-12-15T10:09:50');
    const p = await pagar(ana, ret, TARJETA.aprobada);
    expect(p.body.estado).toBe('Aprobado');
    expect((await sql(`SELECT estado FROM cita`))[0].estado).toBe('Confirmada');
  });

  it('TC-5.2-07 Pago en vuelo al vencer: nadie más toma el turno y la aprobación confirma @P1', async () => {
    await pasarela.control({ pendiente: true });
    await fijarReloj('2026-12-15T10:09:58');
    const p = await pagar(ana, ret, TARJETA.aprobada);
    expect(p.body.estado).toBe('Pendiente');
    await fijarReloj('2026-12-15T10:10:02');
    const luis = await sesion('luis@correo.com');
    const intento = await retener(luis, turno);
    expect(intento.status).toBe(409);
    expect(intento.body.mensaje).toBe(T.turnoTomado);
    await fijarReloj('2026-12-15T10:10:04');
    const tx = await txDe(p.body.id);
    const { marcaSimulada } = await import('../../soporte/cliente');
    await pasarela.forzar(tx.id, { estado: 'APPROVED', webhook: true, marcaTiempo: await marcaSimulada() });
    const cita = await sql(`SELECT estado FROM cita`);
    expect(cita[0].estado).toBe('Confirmada');
  });

  it('TC-5.2-08 Sin respuesta al vencer: En verificación a envío + 10 s y turno Libre @P1', async () => {
    await pasarela.control({ sinRespuesta: true });
    await fijarReloj('2026-12-15T10:09:58');
    const p = await pagar(ana, ret, TARJETA.aprobada);
    expect(p.body.estado).toBe('En verificación');
    expect(p.body.mensaje).toBe(T.sinRespuestaBanco(30));
    const [fila] = await sql(`SELECT to_char(verificacion_desde AT TIME ZONE 'America/Bogota', 'HH24:MI:SS') h FROM pago`);
    expect(fila.h).toBe('10:10:08');
    expect(await estadoTurno(turno)).toBe('Libre');
  }, 30_000);

  it('TC-5.2-09 Envío después del vencimiento: sin llamada a la pasarela @P1', async () => {
    await fijarReloj('2026-12-15T10:10:01');
    const p = await pagar(ana, ret, TARJETA.aprobada);
    expect(p.status).toBe(409);
    expect(p.body.mensaje).toBe(T.retencionVencida);
    expect((await pasarela.estado()).creadas).toBe(0);
  });

  it('TC-5.2-14 y TC-5.2-15 Desafío sin completar vence con el tiempo base; luego se puede retener otro turno @P1', async () => {
    await fijarReloj('2026-12-15T10:05:00');
    const p = await pagar(ana, ret, TARJETA.tresDS);
    expect(p.body.estado).toBe('En autenticación');
    expect(p.body.urlDesafio).toMatch(/^\/banco\/pasarela\/desafio\//);
    await fijarReloj('2026-12-15T10:09:59');
    expect((await get(`/pagos/${p.body.id}`, { token: ana })).body.estado).toBe('En autenticación');
    await fijarReloj('2026-12-15T10:10:00');
    const r = await retencion(ana, ret);
    expect(r.body.estado).toBe('expirada');
    expect(r.body.mensaje).toBe(T.bancoNoConfirmo);
    expect((await txDe(p.body.id)).estado).toBe('VOIDED');
    const [, otro] = await sql(`SELECT id FROM turno ORDER BY inicio`);
    const nueva = await retener(ana, otro.id);
    expect(nueva.status).toBe(201);
    expect(JSON.stringify(nueva.body)).not.toContain('verificación');
  });

  it('TC-5.2-17 Rechazo de la autenticación con tiempo: quedan 2 intentos @P1', async () => {
    await fijarReloj('2026-12-15T10:02:00');
    const p = await pagar(ana, ret, TARJETA.tresDS);
    const tx = await txDe(p.body.id);
    await fijarReloj('2026-12-15T10:03:00');
    await pasarela.desafio(tx.id, 'rechazar');
    const v = await regreso(ana, p.body.id);
    expect(v.body.mensaje).toBe(T.bancoRechazo);
    expect(v.body.intentosRestantes).toBe(2);
    const r = await retencion(ana, ret);
    expect(r.body.estado).toBe('activa');
    expect(r.body.venceA).toContain('10:10');
  });

  it('TC-5.2-18 Cancelar en el banco y reenviar con la misma llave no crea otro intento @P1', async () => {
    await fijarReloj('2026-12-15T10:02:00');
    const tk = await tokenTarjeta(TARJETA.tresDS);
    const p = await post(`/retenciones/${ret}/pagos`, { token: tk, llave: 'intento-3ds-0001' }, { token: ana });
    const tx = await txDe(p.body.id);
    await pasarela.desafio(tx.id, 'cancelar');
    const v = await regreso(ana, p.body.id);
    expect(v.body.mensaje).toBe(T.bancoRechazo);
    const antes = (await pasarela.estado()).creadas;
    const otra = await post(`/retenciones/${ret}/pagos`, { token: tk, llave: 'intento-3ds-0001' }, { token: ana });
    expect(otra.body.id).toBe(p.body.id);
    expect((await pasarela.estado()).creadas).toBe(antes);
    expect(otra.body.intentosRestantes).toBe(2);
  });

  it('TC-5.2-19 Desafío vencido con tiempo restante: MSG-17 y luego paga con otra tarjeta @P1', async () => {
    await fijarReloj('2026-12-15T10:02:00');
    const p = await pagar(ana, ret, TARJETA.tresDS);
    await fijarReloj('2026-12-15T10:06:59');
    expect((await get(`/pagos/${p.body.id}`, { token: ana })).body.estado).toBe('En autenticación');
    await fijarReloj('2026-12-15T10:07:00');
    const v = await get(`/pagos/${p.body.id}`, { token: ana });
    expect(v.body.estado).toBe('Anulado');
    expect(v.body.mensaje).toBe(msg('MSG-17'));
    expect(v.body.intentosRestantes).toBe(2);
    await fijarReloj('2026-12-15T10:08:00');
    const ok = await pagar(ana, ret, TARJETA.aprobada);
    expect(ok.body.estado).toBe('Aprobado');
  });

  it('TC-5.2-20 Tercer fallo por rechazo de autenticación libera el turno @P1', async () => {
    await pagar(ana, ret, TARJETA.fondos);
    await pagar(ana, ret, TARJETA.fondos);
    await fijarReloj('2026-12-15T10:02:00');
    const p = await pagar(ana, ret, TARJETA.tresDS);
    await fijarReloj('2026-12-15T10:03:00');
    await pasarela.desafio((await txDe(p.body.id)).id, 'rechazar');
    const v = await regreso(ana, p.body.id);
    expect(v.body.mensaje).toBe('No pudimos procesar tu pago. El turno se liberó');
    await fijarReloj('2026-12-15T10:03:05');
    expect(await estadoTurno(turno)).toBe('Libre');
  });

  it('TC-5.2-21 y TC-5.2-22 Rechazo en la extensión: MSG-18 y no se puede volver a pagar @P1', async () => {
    await fijarReloj('2026-12-15T10:09:30');
    const p = await pagar(ana, ret, TARJETA.tresDS);
    await fijarReloj('2026-12-15T10:11:00');
    expect(await estadoTurno(turno)).toBe('Retenido');
    await pasarela.desafio((await txDe(p.body.id)).id, 'rechazar');
    const v = await regreso(ana, p.body.id);
    expect(v.body.mensaje).toBe(msg('MSG-18'));
    expect(await estadoTurno(turno)).toBe('Libre');
    await fijarReloj('2026-12-15T10:11:10');
    const otra = await pagar(ana, ret, TARJETA.aprobada);
    expect(otra.status).toBe(409);
    expect(otra.body.mensaje).toBe(T.retencionVencida);
  });

  it('TC-5.2-24 Desafío sin respuesta en la extensión vence a los 5 minutos @P1', async () => {
    await fijarReloj('2026-12-15T10:09:30');
    const p = await pagar(ana, ret, TARJETA.tresDS);
    await fijarReloj('2026-12-15T10:14:29');
    expect((await get(`/pagos/${p.body.id}`, { token: ana })).body.estado).toBe('En autenticación');
    expect(await estadoTurno(turno)).toBe('Retenido');
    await fijarReloj('2026-12-15T10:14:30');
    const r = await retencion(ana, ret);
    expect(r.body.estado).toBe('expirada');
    expect(r.body.mensaje).toBe(T.bancoNoConfirmo);
    expect((await txDe(p.body.id)).estado).toBe('VOIDED');
  });

  it('TC-5.2-25 Con PAR-09 = 1 la cancelación en el banco libera el turno sin invitar a reintentar @P2', async () => {
    await reiniciar();
    await fijarReloj('2026-12-15T09:59:00');
    await cambiarParametros({ 'PAR-09': 1 });
    await fijarReloj('2026-12-15T10:00:00');
    ana = await sesion('ana@correo.com');
    [turno] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    ret = (await retener(ana, turno)).body.id;
    await fijarReloj('2026-12-15T10:02:00');
    const p = await pagar(ana, ret, TARJETA.tresDS);
    await fijarReloj('2026-12-15T10:03:00');
    await pasarela.desafio((await txDe(p.body.id)).id, 'cancelar');
    const v = await regreso(ana, p.body.id);
    expect(v.body.mensaje).toBe('No pudimos procesar tu pago. El turno se liberó');
    expect((await retencion(ana, ret)).body.estado).toBe('expirada');
  });

  it('TC-5.2-16 Ni el PAN ni el CVV quedan en la base de datos @P1', async () => {
    await pagar(ana, ret, TARJETA.fondos);
    await pagar(ana, ret, TARJETA.aprobada);
    const volcado = JSON.stringify(await sql(`SELECT row_to_json(p) FROM pago p`)) + JSON.stringify(await sql(`SELECT row_to_json(a) FROM auditoria a`)) + JSON.stringify(await sql(`SELECT row_to_json(t) FROM trabajo t`));
    const luhn = (s: string) => {
      let suma = 0;
      for (let i = 0; i < s.length; i++) {
        let d = Number(s[s.length - 1 - i]);
        if (i % 2) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
        suma += d;
      }
      return suma % 10 === 0;
    };
    const candidatos = (volcado.match(/\d{13,19}/g) ?? []).filter(luhn);
    expect(candidatos.filter((c) => c === TARJETA.aprobada || c === TARJETA.fondos)).toEqual([]);
  });
});
