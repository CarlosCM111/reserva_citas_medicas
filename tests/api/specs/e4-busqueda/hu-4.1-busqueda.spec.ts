import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { T, msg } from '@medireserva/mensajes';
import { cambiarParametros, cerrarBd, crearEspecialidad, crearMedico, crearTurnos, fijarReloj, get, horas, ids, ipNueva, pacientesDePrueba, reiniciar, retener, sesion } from '../../soporte/cliente';

const buscar = (q: Record<string, string>, o: { ip?: string; token?: string } = {}) => get(`/busqueda?${new URLSearchParams(q).toString()}`, { ip: o.ip ?? ipNueva(), token: o.token });
let derm: string;

describe('HU-4.1 Buscar turnos disponibles @inc2', () => {
  beforeEach(async () => {
    await reiniciar();
    derm = (await ids('Núñez', 'Sede Norte', 'Dermatología')).especialidadId;
  });
  afterAll(cerrarBd);

  it('TC-4.1-02 Exigir la especialidad @P2', async () => {
    const r = await get('/busqueda', { ip: ipNueva() });
    expect(r.status).toBe(400);
    expect(r.body.mensaje).toBe(msg('MSG-16'));
  });

  it('TC-4.1-05 Aceptar 31 días y rechazar 32 @P1', async () => {
    const a = await buscar({ especialidadId: derm, desde: '2026-12-15', hasta: '2027-01-14' });
    expect(a.status).toBe(200);
    expect(a.body.desde).toBe('2026-12-15');
    expect(a.body.hasta).toBe('2027-01-14');
    const b = await buscar({ especialidadId: derm, desde: '2026-12-15', hasta: '2027-01-15' });
    expect(b.status).toBe(400);
    expect(b.body.mensaje).toBe(T.rangoMaximo);
  });

  it('TC-4.1-06 Rechazar rango invertido y fechas pasadas @P2', async () => {
    const a = await buscar({ especialidadId: derm, desde: '2026-12-20', hasta: '2026-12-10' });
    expect(a.status).toBe(400);
    expect(a.body.mensaje).toBe(T.fechaFinalPosterior);
    const b = await buscar({ especialidadId: derm, desde: '2026-12-10', hasta: '2026-12-12' });
    expect(b.status).toBe(400);
    expect(b.body.mensaje).toBe(T.fechasDesdeHoy);
  });

  it('TC-4.1-07 Recortar el rango en el último día reservable y rechazar después @P1', async () => {
    await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2027-02-13T09:00']);
    const a = await buscar({ especialidadId: derm, desde: '2027-02-01', hasta: '2027-02-20' });
    expect(a.status).toBe(200);
    expect(a.body.hasta).toBe('2027-02-13');
    expect(a.body.aviso).toBe('Mostramos turnos hasta el 13/02/2027, el último día reservable');
    expect(a.body.entradas[0].dias.at(-1).fecha).toBe('2027-02-13');
    const b = await buscar({ especialidadId: derm, desde: '2027-02-14', hasta: '2027-02-20' });
    expect(b.status).toBe(400);
    expect(b.body.mensaje).toBe('Solo puedes reservar hasta el 13/02/2027');
  });

  it('TC-4.1-08 Buscar por nombre sin tildes, mayúsculas ni espacios @P2', async () => {
    await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-16T09:00']);
    await crearTurnos('Peña', 'Sede Norte', 'Dermatología', ['2026-12-16T10:00']);
    await crearTurnos("O'Connor", 'Sede Norte', 'Dermatología', ['2026-12-16T11:00']);
    const casos: [string, string][] = [
      ['nunez', 'Dr. Andrés Núñez'],
      ['PEÑA', 'Dra. Lucía Peña'],
      [' peña ', 'Dra. Lucía Peña'],
      ["o'con", "Mary O'Connor"],
    ];
    for (const [texto, medico] of casos) {
      const r = await buscar({ especialidadId: derm, medico: texto });
      expect(r.status, texto).toBe(200);
      expect(r.body.entradas.map((e: any) => e.medico), texto).toEqual([medico]);
    }
  });

  it('TC-4.1-09 Exigir 3 caracteres en el nombre @P3', async () => {
    await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-16T09:00']);
    const a = await buscar({ especialidadId: derm, medico: 'nu' });
    expect(a.status).toBe(400);
    expect(a.body.mensaje).toBe(T.minimoCaracteres);
    const b = await buscar({ especialidadId: derm, medico: 'nuñ' });
    expect(b.body.entradas[0].medico).toBe('Dr. Andrés Núñez');
  });

  it('TC-4.1-11 Informar que no hay turnos en todo el horizonte @P2', async () => {
    const cardio = await crearEspecialidad('Cardiología', [{ sede: 'Sede Sur', valor: 95000 }]);
    const sur = (await ids('Núñez', 'Sede Sur', 'Dermatología')).sedeId;
    const r = await buscar({ especialidadId: cardio, sedeId: sur });
    expect(r.status).toBe(200);
    expect(r.body.entradas).toEqual([]);
    expect(r.body.vacio.mensaje).toBe('No hay turnos disponibles de Cardiología en los próximos 60 días. Prueba otra sede o vuelve a consultar más tarde');
  });

  it('TC-4.1-15 Ordenar por primer turno y desempatar con intercalación española @P2', async () => {
    await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-16T08:00']);
    await crearTurnos('Peña', 'Sede Norte', 'Dermatología', ['2026-12-15T14:00']);
    await crearTurnos('Ortiz', 'Sede Norte', 'Dermatología', ['2026-12-16T08:00']);
    await crearTurnos('Álvarez', 'Sede Sur', 'Dermatología', ['2026-12-16T08:00']);
    await crearTurnos('Úsuga', 'Sede Norte', 'Dermatología', ['2026-12-16T08:00']);
    const r = await buscar({ especialidadId: derm });
    expect(r.body.entradas.map((e: any) => e.medico)).toEqual(['Dra. Lucía Peña', 'Dr. Álvarez', 'Dr. Andrés Núñez', 'Dra. Patricia Ortiz', 'Dra. Úsuga']);
  });

  it('TC-4.1-18 Mostrar una entrada por médico y sede @P2', async () => {
    await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-16T08:00']);
    await crearTurnos('Núñez', 'Sede Sur', 'Dermatología', ['2026-12-17T08:00']);
    const a = await buscar({ especialidadId: derm });
    expect(a.body.entradas.map((e: any) => e.etiqueta)).toEqual(['Dr. Andrés Núñez · Sede Norte', 'Dr. Andrés Núñez · Sede Sur']);
    const sur = (await ids('Núñez', 'Sede Sur', 'Dermatología')).sedeId;
    const b = await buscar({ especialidadId: derm, sedeId: sur });
    expect(b.body.entradas.map((e: any) => e.etiqueta)).toEqual(['Dr. Andrés Núñez · Sede Sur']);
  });

  it('TC-4.1-20 Limitar 60 búsquedas por minuto por IP sin sesión @P1', async () => {
    const ip = '181.50.3.7';
    for (let i = 0; i < 60; i++) expect((await buscar({ especialidadId: derm }, { ip })).status).toBe(200);
    const r = await buscar({ especialidadId: derm }, { ip });
    expect(r.status).toBe(429);
    expect(r.body.mensaje).toBe(T.muchasBusquedas);
    expect((await buscar({ especialidadId: derm }, { ip: '181.50.3.8' })).status).toBe(200);
  });

  it('TC-4.1-21 Limitar 120 búsquedas por minuto por usuario @P2', async () => {
    const ana = await sesion('ana@correo.com');
    for (let i = 0; i < 120; i++) expect((await buscar({ especialidadId: derm }, { token: ana })).status).toBe(200);
    expect((await buscar({ especialidadId: derm }, { token: ana })).status).toBe(429);
  });

  it('TC-4.1-22 Aplicar 600 por minuto a la IP de la sede @P2', async () => {
    for (let i = 0; i < 200; i++) expect((await buscar({ especialidadId: derm }, { ip: '190.25.10.4' })).status).toBe(200);
  });

  it('TC-4.1-16 Mantener la foto de la consulta con retenciones de otros pacientes @P1 @concurrencia', async () => {
    // 40 entradas médico-sede, cada una con su primer turno a una hora distinta
    for (let i = 1; i <= 40; i++) {
      await crearMedico(`Dr. Prueba ${String(i).padStart(2, '0')}`, 'Sede Norte', 'Dermatología');
      const h = 8 * 60 + i * 5;
      await crearTurnos(`Dr. Prueba ${String(i).padStart(2, '0')}`, 'Sede Norte', 'Dermatología', [`2026-12-16T${String(Math.floor(h / 60)).padStart(2, '0')}:${String(h % 60).padStart(2, '0')}`], 5);
    }
    await fijarReloj('2026-12-15T10:00:00');
    const p1 = await buscar({ especialidadId: derm });
    expect(p1.body.entradas).toHaveLength(20);
    // Luis retiene el primer turno del médico 20
    const luis = await sesion('luis@correo.com');
    const t20 = p1.body.entradas[19].dias[0].turnos[0].id;
    expect((await retener(luis, t20)).status).toBe(201);
    await fijarReloj('2026-12-15T10:00:05');
    const p2 = await get(`/busqueda?cursor=${p1.body.siguiente}&especialidadId=${derm}`, { ip: ipNueva() });
    expect(p2.body.pagina).toBe(2);
    const todos = [...p1.body.entradas, ...p2.body.entradas].map((e: any) => e.medico);
    expect(new Set(todos).size).toBe(40);
    expect(p2.body.entradas[0].medico).toBe('Dr. Prueba 21');
    const ana = await sesion('ana@correo.com');
    const r = await retener(ana, t20);
    expect(r.status).toBe(409);
    expect(r.body.mensaje).toBe(T.turnoTomado);
  });

  it('TC-2.5-22 Conservar la vigencia de un cursor ya emitido @P2', async () => {
    for (let i = 1; i <= 40; i++) {
      await crearMedico(`Dr. Cursor ${String(i).padStart(2, '0')}`, 'Sede Norte', 'Dermatología');
      await crearTurnos(`Dr. Cursor ${String(i).padStart(2, '0')}`, 'Sede Norte', 'Dermatología', [`2026-12-17T${String(8 + Math.floor(i / 6)).padStart(2, '0')}:${String((i % 6) * 10).padStart(2, '0')}`], 10);
    }
    await fijarReloj('2026-12-15T10:00:00');
    const ana = await buscar({ especialidadId: derm });
    await fijarReloj('2026-12-15T10:01:00');
    await cambiarParametros({ 'PAR-34': 1 });
    await fijarReloj('2026-12-15T10:02:00');
    const luis = await buscar({ especialidadId: derm });
    await fijarReloj('2026-12-15T10:03:00');
    const luis2 = await get(`/busqueda?cursor=${luis.body.siguiente}&especialidadId=${derm}`, { ip: ipNueva() });
    expect(luis2.body.pagina).toBe(1);
    expect(luis2.body.aviso).toBe(T.resultadosActualizados);
    await fijarReloj('2026-12-15T10:04:59');
    const ana2 = await get(`/busqueda?cursor=${ana.body.siguiente}&especialidadId=${derm}`, { ip: ipNueva() });
    expect(ana2.body.pagina).toBe(2);
    expect(ana2.body.entradas).toHaveLength(20);
  });

  it('Turnos del día bajo demanda y antelación mínima en la API @P2', async () => {
    await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-15T10:55', '2026-12-15T11:00', '2026-12-16T09:00'], 5);
    const r = await buscar({ especialidadId: derm });
    const e = r.body.entradas[0];
    expect(e.dias[0].turnos.map((t: any) => t.hora)).toEqual(['11:00']);
    expect(e.dias[1].turnos).toBeUndefined();
    const d = await get(`/busqueda/dia?cursor=${r.body.cursor}&entrada=${encodeURIComponent(e.clave)}&fecha=2026-12-16`);
    expect(d.body.turnos.map((t: any) => t.hora)).toEqual(['09:00']);
    expect(r.body.zona).toBe('Hora de Bogotá');
    void pacientesDePrueba;
    void horas;
  });
});
