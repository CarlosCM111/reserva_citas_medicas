import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { T } from '@medireserva/mensajes';
import { catalogo, cerrarBd, crearTurnos, fijarConvenio, fijarReloj, pasarela, post, reiniciar, retener, sesion, sql, pagar } from '../../soporte/cliente';

const copago = (laura: string, tarifa: number, tipo: 'porcentaje' | 'fijo', valor: number) => post('/admin/convenios/copago', { tarifa, tipo, valor }, { token: laura });

describe('HU-2.3 Configurar convenios con EPS @inc3', () => {
  let laura: string;
  beforeEach(async () => {
    await reiniciar();
    await fijarReloj('2026-12-15T10:00:00');
    laura = await sesion('laura@clinica.com');
  });
  afterAll(cerrarBd);

  it('TC-2.3-01 Copago porcentual con decimales: 17,5 % de 85.000 = 14.875 COP en la retención de Ana @P2', async () => {
    const ana = await sesion('ana@correo.com');
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const r = await retener(ana, t);
    const v = await post(`/retenciones/${r.body.id}/eps`, {}, { token: ana });
    expect(v.body.monto).toBe(14875);
    expect(v.body.eps.copagoTexto).toBe('Copago: 14.875 COP');
  });

  it('TC-2.3-02 Bordes 0 % y 100 % @P2', async () => {
    expect((await copago(laura, 85000, 'porcentaje', 0)).body.copago).toBe(0);
    expect((await copago(laura, 85000, 'porcentaje', 100)).body.copago).toBe(85000);
  });

  it('TC-2.3-03 El copago fijo nunca supera la tarifa particular @P2', async () => {
    expect((await copago(laura, 85000, 'fijo', 4500)).body.copago).toBe(4500);
    expect((await copago(laura, 3000, 'fijo', 4500)).body.copago).toBe(3000);
  });

  it('TC-2.3-04 Redondeo al peso, mitad hacia arriba @P2', async () => {
    expect((await copago(laura, 85001, 'porcentaje', 10)).body.copago).toBe(8500);
    expect((await copago(laura, 85005, 'porcentaje', 10)).body.copago).toBe(8501);
  });

  it('TC-2.3-05 Salud Total no cubre Dermatología: mensaje y pago particular @P2', async () => {
    const luis = await sesion('luis@correo.com');
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const r = await retener(luis, t);
    expect(r.body.coberturas.map((c: any) => c.texto)).toEqual(['Pago particular', 'Usar mi EPS']);
    const v = await post(`/retenciones/${r.body.id}/eps`, {}, { token: luis });
    expect(v.body.eps.mensaje).toBe(T.epsNoCubreMediReserva);
    expect(v.body.eps.particular).toBe('Pagar como particular: 85.000 COP');
    expect(v.body.monto).toBe(85000);
  });

  it('TC-2.3-06 (API) El mismo copago en la retención, en la solicitud a la pasarela y en la cita @P2', async () => {
    const ana = await sesion('ana@correo.com');
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const r = await retener(ana, t);
    await post(`/retenciones/${r.body.id}/eps`, {}, { token: ana });
    const p = await pagar(ana, r.body.id);
    expect(p.body.estado).toBe('Aprobado');
    const tx = (await pasarela.transacciones()).at(-1);
    expect(tx.monto).toBe(14875);
    const [c] = await sql(`SELECT monto, cobertura, tarifa FROM cita`);
    expect(c).toMatchObject({ monto: 14875, cobertura: 'EPS Andina', tarifa: 85000 });
  });

  it('TC-2.3-07 Rechazar porcentajes fuera de 0 a 100 y fijos negativos; nada se guarda @P2', async () => {
    const c = await catalogo();
    const [eps] = await sql(`SELECT id FROM eps WHERE nombre = 'EPS Andina'`);
    const antes = (await sql(`SELECT count(*)::int n FROM convenio_eps`))[0].n;
    const base = { epsId: eps.id, especialidadId: c.esp('Medicina general') };
    const a = await post('/admin/convenios', { ...base, tipo: 'porcentaje', valor: 101 }, { token: laura });
    const b = await post('/admin/convenios', { ...base, tipo: 'porcentaje', valor: -1 }, { token: laura });
    const f = await post('/admin/convenios', { ...base, tipo: 'fijo', valor: -100 }, { token: laura });
    expect([a.status, b.status, f.status]).toEqual([400, 400, 400]);
    expect(a.body.mensaje).toBe('El porcentaje debe estar entre 0 y 100');
    expect(b.body.mensaje).toBe('El porcentaje debe estar entre 0 y 100');
    expect(f.body.mensaje).toBe('El copago fijo debe ser un valor entero mayor o igual a 0');
    expect((await sql(`SELECT count(*)::int n FROM convenio_eps`))[0].n).toBe(antes);
    const ok = await post('/admin/convenios', { ...base, tipo: 'porcentaje', valor: 12.5 }, { token: laura });
    expect(ok.status).toBe(201);
  });

  it('Un convenio con copago fijo se aplica en la retención (fijo 4.500) @P2', async () => {
    await fijarConvenio('EPS Andina', 'Dermatología', { tipo: 'fijo', valor: 4500 });
    const ana = await sesion('ana@correo.com');
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const r = await retener(ana, t);
    expect((await post(`/retenciones/${r.body.id}/eps`, {}, { token: ana })).body.monto).toBe(4500);
  });
});
