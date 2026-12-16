import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { T } from '@medireserva/mensajes';
import {
  auditoria,
  breaker,
  cerrarBd,
  correosPara,
  crearTurnos,
  fijarConvenio,
  fijarReloj,
  get,
  pagar,
  pasarela,
  post,
  procesarTrabajos,
  reiniciar,
  retener,
  sesion,
  simEps,
  sql,
} from '../../soporte/cliente';

const usarEps = (tk: string, ret: string, b: Record<string, unknown> = {}) => post(`/retenciones/${ret}/eps`, b, { token: tk });

describe('HU-5.3 Validar cobertura EPS y calcular copago @inc3', () => {
  let ana: string;
  let turno: string;
  let ret: string;
  beforeEach(async () => {
    await reiniciar();
    await fijarReloj('2026-12-15T10:00:00');
    ana = await sesion('ana@correo.com');
    [turno] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    ret = (await retener(ana, turno)).body.id;
  });
  afterAll(cerrarBd);

  it('TC-5.1-04 El resumen ofrece "Pago particular" y "Usar mi EPS" cuando la EPS tiene convenio en la sede @P1', async () => {
    const r = await get(`/retenciones/${ret}`, { token: ana });
    expect(r.body.coberturas.map((c: any) => c.texto)).toEqual(['Pago particular', 'Usar mi EPS']);
  });

  it('TC-5.3-01 Valida con el documento de la cuenta enmascarado; copago 14.875 COP con "Pagar copago" @P1', async () => {
    const r0 = await get(`/retenciones/${ret}`, { token: ana });
    expect(r0.body.eps.validaremos).toBe('Validaremos tu afiliación con CC ******4050');
    const v = await usarEps(ana, ret);
    expect(v.status).toBe(200);
    expect(v.body.eps.copagoTexto).toBe('Copago: 14.875 COP');
    const { consultas } = await simEps.estado();
    expect(consultas.at(-1)).toMatchObject({ documento: '1020304050', eps: 'EPS Andina', especialidad: 'Dermatología' });
  });

  it('TC-5.3-02 Copago 0: Confirmada con pago "No aplica" y ninguna llamada a la pasarela; comprobante con "Copago: 0 COP" @P1', async () => {
    await fijarConvenio('EPS Andina', 'Dermatología', { valor: 0 });
    const v = await usarEps(ana, ret);
    expect(v.body.monto).toBe(0);
    const antes = (await pasarela.estado()).creadas;
    const c = await post(`/retenciones/${ret}/confirmar`, {}, { token: ana });
    expect(c.status).toBe(200);
    expect(c.body.cita.estado).toBe('Confirmada');
    expect((await pasarela.estado()).creadas).toBe(antes);
    expect((await sql(`SELECT count(*)::int n FROM pago`))[0].n).toBe(0);
    const mis = await get('/mis-citas', { token: ana });
    expect(mis.body.citas[0].estadoPago).toBe('No aplica');
    await procesarTrabajos();
    const [correo] = await correosPara('ana@correo.com', 1);
    expect(correo.Text).toContain('Copago: 0 COP');
  });

  it('TC-5.3-03 Afiliación inactiva: mensaje y "Pagar como particular: 85.000 COP" en la misma retención @P1', async () => {
    await simEps.control({ modo: 'inactiva' });
    const v = await usarEps(ana, ret);
    expect(v.body.eps.mensaje).toBe('Tu EPS reporta la afiliación como inactiva');
    expect(v.body.eps.particular).toBe('Pagar como particular: 85.000 COP');
    expect(v.body.id).toBe(ret);
    expect(v.body.estado).toBe('activa');
    const p = await post(`/retenciones/${ret}/particular`, {}, { token: ana });
    expect(p.body.monto).toBe(85000);
  });

  it('TC-5.3-04 La EPS no cubre la especialidad: mensaje y opción particular @P1', async () => {
    await simEps.control({ modo: 'sin_cobertura' });
    const v = await usarEps(ana, ret);
    expect(v.body.eps.mensaje).toBe('Tu EPS no cubre esta especialidad');
    expect(v.body.cobertura).toBe('particular');
  });

  it('TC-5.3-05 Timeout de la EPS: un solo reintento y la retención no se extiende @P1', async () => {
    await simEps.control({ modo: 'timeout' });
    const vence0 = (await sql(`SELECT vence_base FROM retencion WHERE id = $1`, [ret]))[0].vence_base.getTime();
    const t0 = Date.now();
    const a = await usarEps(ana, ret);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(9500);
    expect(a.body.eps.mensaje).toBe(T.epsSinRespuestaReintentar);
    expect(a.body.eps.puedeReintentar).toBe(true);
    const b = await usarEps(ana, ret);
    expect(b.body.eps.mensaje).toBe('Tu EPS no responde en este momento');
    expect(b.body.eps.puedeReintentar).toBe(false);
    const n = (await simEps.estado()).consultas.length;
    const c = await usarEps(ana, ret);
    expect(c.body.eps.mensaje).toBe('Tu EPS no responde en este momento');
    expect((await simEps.estado()).consultas.length).toBe(n);
    expect((await sql(`SELECT vence_base FROM retencion WHERE id = $1`, [ret]))[0].vence_base.getTime()).toBe(vence0);
  }, 60_000);

  it('TC-5.3-06 Con el circuit breaker de la EPS abierto no se consulta @P1', async () => {
    await breaker('eps:EPS Andina', true);
    const v = await usarEps(ana, ret);
    expect(v.body.eps.mensaje).toBe('Tu EPS no responde en este momento');
    expect(v.body.eps.particular).toBe('Pagar como particular: 85.000 COP');
    expect((await simEps.estado()).consultas).toHaveLength(0);
  });

  it('TC-5.3-07 Autorización vigente: se calcula el copago y continúa @P1', async () => {
    await fijarConvenio('EPS Andina', 'Dermatología', { valor: 17.5, autorizacion: true });
    const sin = await usarEps(ana, ret);
    expect(sin.status).toBe(400);
    expect(sin.body.mensaje).toBe(T.ingresaAutorizacion);
    const v = await usarEps(ana, ret, { autorizacion: 'AUT-2026-778899' });
    expect(v.body.monto).toBe(14875);
    expect(v.body.eps.autorizacion).toBe('AUT-2026-778899');
  });

  it('TC-5.3-08 Autorización vencida: "La autorización no es válida o venció" con opción particular @P1', async () => {
    await fijarConvenio('EPS Andina', 'Dermatología', { valor: 17.5, autorizacion: true });
    const v = await usarEps(ana, ret, { autorizacion: 'AUT-2025-000111' });
    expect(v.body.eps.mensaje).toBe('La autorización no es válida o venció');
    expect(v.body.eps.particular).toBe('Pagar como particular: 85.000 COP');
  });

  it('TC-5.3-09 Timeout de 10 s en el borde: 9,9 s se usa; 10,1 s se descarta @P1', async () => {
    await simEps.control({ demoraMs: 9_900 });
    const a = await usarEps(ana, ret);
    expect(a.body.monto).toBe(14875);
    await post(`/retenciones/${ret}/particular`, {}, { token: ana });
    await simEps.control({ demoraMs: 10_100 });
    const b = await usarEps(ana, ret);
    expect(b.body.eps.mensaje).toBe(T.epsSinRespuestaReintentar);
    await new Promise((r) => setTimeout(r, 400));
    expect((await get(`/retenciones/${ret}`, { token: ana })).body.monto).toBe(85000);
  }, 60_000);

  it('TC-5.3-10 Un documento enviado por el cliente se ignora y queda auditado @P1', async () => {
    await usarEps(ana, ret, { documento: '79888777' });
    expect((await simEps.estado()).consultas.at(-1).documento).toBe('1020304050');
    expect(await auditoria(`accion = 'Manipulación de documento EPS'`)).toHaveLength(1);
  });

  it('TC-5.3-11 CC con puntos, espacios y ceros a la izquierda @P1', async () => {
    await sql(`UPDATE usuario SET documento_original = '1.020.304.050' WHERE correo = 'ana@correo.com'`);
    await usarEps(ana, ret);
    expect((await simEps.estado()).consultas.at(-1).documento).toBe('1020304050');
    await post(`/retenciones/${ret}/particular`, {}, { token: ana });
    await sql(`UPDATE usuario SET documento_original = '0012 345 678' WHERE correo = 'ana@correo.com'`);
    await usarEps(ana, ret);
    expect((await simEps.estado()).consultas.at(-1).documento).toBe('0012345678');
  });

  it('TC-5.3-12 CE y PA conservan guiones y puntos @P1', async () => {
    await sql(`UPDATE usuario SET tipo_doc = 'CE', documento_original = 'e-0012345' WHERE correo = 'ana@correo.com'`);
    await usarEps(ana, ret);
    expect((await simEps.estado()).consultas.at(-1)).toMatchObject({ documento: 'E-0012345', tipo: 'CE' });
    await post(`/retenciones/${ret}/particular`, {}, { token: ana });
    await sql(`UPDATE usuario SET tipo_doc = 'PA', documento_original = 'AB-123.456' WHERE correo = 'ana@correo.com'`);
    await usarEps(ana, ret);
    expect((await simEps.estado()).consultas.at(-1)).toMatchObject({ documento: 'AB-123.456', tipo: 'PA' });
  });

  it('TC-5.3-13 Tarifa 85.005 y 10 %: 8.501 COP en resumen, pasarela y comprobante @P1', async () => {
    await sql(`UPDATE retencion SET monto = 85005, tarifa = 85005 WHERE id = $1`, [ret]);
    await fijarConvenio('EPS Andina', 'Dermatología', { valor: 10 });
    const v = await usarEps(ana, ret);
    expect(v.body.eps.copagoTexto).toBe('Copago: 8.501 COP');
    expect(v.body.resumen).toContain('8.501 COP');
    await pagar(ana, ret);
    expect((await pasarela.transacciones()).at(-1).monto).toBe(8501);
    await procesarTrabajos();
    const [correo] = await correosPara('ana@correo.com', 1);
    expect(correo.Text).toContain('Valor pagado: 8.501 COP');
  });

  it('TC-5.4-08 Copago 0 se confirma aunque el circuit breaker de la pasarela esté abierto @P1', async () => {
    await fijarConvenio('EPS Andina', 'Dermatología', { valor: 0 });
    await breaker('pasarela', true);
    await usarEps(ana, ret);
    const c = await post(`/retenciones/${ret}/confirmar`, {}, { token: ana });
    expect(c.body.cita.estado).toBe('Confirmada');
  });

  it('TC-8.1-03 El comprobante muestra la cobertura "EPS Andina" y el valor pagado 14.875 COP @P1', async () => {
    await usarEps(ana, ret);
    await pagar(ana, ret);
    await procesarTrabajos();
    const [correo] = await correosPara('ana@correo.com', 1);
    expect(correo.Text).toContain('Valor pagado: 14.875 COP');
    expect(correo.Text).toContain('Cobertura: EPS Andina · Copago: 14.875 COP');
    const [c] = await sql(`SELECT cobertura, monto FROM cita`);
    expect(c).toMatchObject({ cobertura: 'EPS Andina', monto: 14875 });
  });
});
