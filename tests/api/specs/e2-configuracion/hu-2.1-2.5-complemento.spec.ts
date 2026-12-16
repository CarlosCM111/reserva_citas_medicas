/**
 * Casos de HU-2.1, HU-2.2, HU-2.4 y HU-2.5 que la Fase 3 dejó manuales o sin prueba (automatización V7).
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { msg, T } from '@medireserva/mensajes';
import {
  auditoria,
  catalogo,
  cerrarBd,
  citaPagada,
  comprobantePdf,
  crearEspecialidad,
  crearTurnos,
  del,
  fijarReloj,
  get,
  horas,
  ipNueva,
  pagar,
  pasarela,
  post,
  put,
  reiniciar,
  retener,
  sesion,
  sql,
  TARJETA,
  textoPdf,
} from '../../soporte/cliente';

const buscar = (q: Record<string, string>) => get(`/busqueda?${new URLSearchParams(q).toString()}`, { ip: ipNueva() });
const diaBusqueda = async (q: Record<string, string>, fecha: string) => {
  const r = await buscar(q);
  const e = r.body.entradas?.[0];
  if (!e) return { r, horas: [] as string[] };
  const d = await get(`/busqueda/dia?${new URLSearchParams({ cursor: r.body.cursor ?? r.body.id ?? '', entrada: e.clave, fecha })}`, { ip: ipNueva() });
  return { r, horas: (d.body.turnos ?? []).map((t: any) => t.hora) as string[] };
};

describe('HU-2.1 y HU-2.2 Sedes y tarifas (V7) @inc1', () => {
  let laura: string;
  let c: Awaited<ReturnType<typeof catalogo>>;
  beforeEach(async () => {
    await reiniciar();
    await fijarReloj('2026-12-15T10:00:00');
    laura = await sesion('laura@clinica.com');
    c = await catalogo();
  });
  afterAll(cerrarBd);

  const tarifa = (valor: unknown, vigenteDesde = '2026-12-16') =>
    post('/tarifas', { especialidadId: c.esp('Dermatología'), sedeId: c.sede('Sede Norte'), valor, vigenteDesde }, { token: laura });

  it('TC-2.1-01 Crear una sede con zona horaria IANA: listada, asignable a médicos y auditada @P3', async () => {
    const r = await post('/sedes', { nombre: 'Sede Usaquén', direccion: 'Calle 127 # 15-20', ciudad: 'Bogotá', zona: 'America/Bogota' }, { token: laura });
    expect(r.status).toBe(201);
    expect(r.body.mensaje).toBe('Sede creada');
    const cat = await catalogo();
    expect(cat.sedes.find((s) => s.nombre === 'Sede Usaquén')).toMatchObject({ zona: 'America/Bogota', activa: true });
    const a = await put(`/medicos/${c.medico('Ortiz')}/combinaciones`, { combinaciones: [{ especialidadId: c.esp('Dermatología'), sedeId: c.sede('Sede Norte') }, { especialidadId: c.esp('Dermatología'), sedeId: r.body.id }] }, { token: laura });
    expect(a.status).toBe(200);
    expect(await sql(`SELECT 1 FROM medico_especialidad_sede WHERE sede_id = $1`, [r.body.id])).toHaveLength(1);
    expect(await auditoria(`accion = 'Alta de sede' AND resultado = 'Éxito'`)).toHaveLength(1);
  });

  it('TC-2.2-01 Aplicar la tarifa nueva según la hora de la retención (85.000 y luego 90.000) @P2', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2027-01-05T09:00']);
    await fijarReloj('2026-12-31T23:59:00');
    const ana = await sesion('ana@correo.com');
    const a = await retener(ana, t);
    expect(a.body.monto).toBe(85000);
    expect((await del(`/retenciones/${a.body.id}`, { token: ana })).status).toBe(200);
    await fijarReloj('2027-01-01T00:00:00');
    const ana2 = await sesion('ana@correo.com');
    const b = await retener(ana2, t);
    expect(b.status).toBe(201);
    expect(b.body.monto).toBe(90000);
  });

  it('TC-2.2-02 Conservar el precio de una cita ya confirmada (85.000) en la cita, Mis citas y el comprobante @P2', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2027-01-10T09:00']);
    await fijarReloj('2026-12-20T10:00:00');
    const x = await citaPagada(await sesion('ana@correo.com'), t);
    await fijarReloj('2027-01-01T08:00:00');
    const ana = await sesion('ana@correo.com');
    expect((await get(`/citas/${x.citaId}`, { token: ana })).body.montoTexto).toBe('85.000 COP');
    const m = await get('/mis-citas', { token: ana });
    expect(m.body.citas.find((z: any) => z.id === x.citaId).montoTexto).toBe('85.000 COP');
    expect(await textoPdf(await comprobantePdf(ana, x.citaId))).toContain('Valor pagado: 85.000 COP');
  });

  it('TC-2.2-03 Rechazar tarifas de 0 y negativas @P2', async () => {
    for (const v of [0, -5000]) {
      const r = await tarifa(v);
      expect(r.status, String(v)).toBe(400);
      expect(r.body.mensaje).toBe('La tarifa debe ser mayor que 0');
    }
  });

  it('TC-2.2-04 Rechazar decimales y aceptar el mínimo de 1 COP @P2', async () => {
    const a = await tarifa('85000,50');
    expect(a.status).toBe(400);
    expect(a.body.mensaje).toBe('La tarifa debe ser un valor entero en pesos');
    const b = await tarifa(1);
    expect(b.status).toBe(200);
    expect(b.body.mensaje).toBe(T.tarifaGuardada);
  });

  it('TC-2.2-05 Rechazar una vigencia que empieza hoy y aceptar la de mañana @P2', async () => {
    const a = await tarifa(90000, '2026-12-15');
    expect(a.status).toBe(400);
    expect(a.body.mensaje).toBe('La vigencia debe empezar a partir de mañana');
    const b = await tarifa(90000, '2026-12-16');
    expect(b.status).toBe(200);
  });

  it('TC-2.2-06 Impedir publicar horario sin tarifa vigente (Neurología, Sede Norte) @P2', async () => {
    const neuro = await crearEspecialidad('Neurología');
    const ortiz = c.medico('Ortiz');
    await sql(`INSERT INTO medico_especialidad_sede VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [ortiz, neuro, c.sede('Sede Norte')]);
    const r = await put(`/agenda/${ortiz}/plantilla`, { sedeId: c.sede('Sede Norte'), especialidadId: neuro, duracion: 20, vigenteDesde: '2026-12-21', franjas: [{ diaSemana: 1, inicio: '08:00', fin: '12:00' }] }, { token: laura });
    expect(r.status).toBe(409);
    expect(r.body.mensaje).toBe('Configura la tarifa de Neurología en Sede Norte antes de publicar el horario');
    expect(await sql(`SELECT 1 FROM plantilla_horario WHERE especialidad_id = $1`, [neuro])).toHaveLength(0);
  });
});

describe('HU-2.4 Festivos y cierres de sede (V7) @inc1', () => {
  let c: Awaited<ReturnType<typeof catalogo>>;
  beforeEach(async () => {
    await reiniciar();
    await fijarReloj('2026-12-15T10:00:00');
    c = await catalogo();
  });
  afterAll(cerrarBd);

  it('TC-2.4-01 Ocultar los turnos de un festivo nacional con la nota del día @P3', async () => {
    await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-24T09:00', '2026-12-25T09:00', '2026-12-26T09:00']);
    const r = await buscar({ especialidadId: c.esp('Dermatología'), desde: '2026-12-24', hasta: '2026-12-26' });
    expect(r.status).toBe(200);
    expect(r.body.notas).toContain('25/12/2026: sede cerrada por festivo');
    const dias = r.body.entradas[0].dias.map((d: any) => d.fecha);
    expect(dias).toEqual(['2026-12-24', '2026-12-26']);
  });

  it('TC-2.4-02 Mostrar los turnos que tocan los bordes de un cierre parcial (13:40 y 18:00 visibles) @P3', async () => {
    await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', horas('2026-12-18', '08:00', '20:00'));
    const laura = await sesion('laura@clinica.com');
    const k = await post('/cierres', { sedeId: c.sede('Sede Norte'), inicio: '2026-12-18T14:00', fin: '2026-12-18T18:00', motivo: 'Fumigación' }, { token: laura });
    expect(k.status).toBe(200);
    const { r, horas: visibles } = await diaBusqueda({ especialidadId: c.esp('Dermatología'), sedeId: c.sede('Sede Norte'), desde: '2026-12-18', hasta: '2026-12-18' }, '2026-12-18');
    expect(r.body.entradas[0].dias[0].cantidad).toBe(24);
    const lista = r.body.entradas[0].dias[0].turnos?.map((t: any) => t.hora) ?? visibles;
    expect(lista).toContain('13:40');
    expect(lista).toContain('18:00');
    for (const h of ['14:00', '15:00', '16:20', '17:40']) expect(lista).not.toContain(h);
  });

  it('TC-2.4-03 Ocultar un turno de 30 min que cruza parcialmente el cierre (13:45) @P3', async () => {
    await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T13:15', '2026-12-18T13:45', '2026-12-18T18:00'], 30);
    const laura = await sesion('laura@clinica.com');
    await post('/cierres', { sedeId: c.sede('Sede Norte'), inicio: '2026-12-18T14:00', fin: '2026-12-18T18:00', motivo: 'Fumigación' }, { token: laura });
    const r = await buscar({ especialidadId: c.esp('Dermatología'), sedeId: c.sede('Sede Norte'), desde: '2026-12-18', hasta: '2026-12-18' });
    const lista = r.body.entradas[0].dias[0].turnos.map((t: any) => t.hora);
    expect(lista).toEqual(['13:15', '18:00']);
  });

  it('TC-2.4-08 Validar permisos de festivos y cierres por rol (Admin. de Sede Norte) @P3', async () => {
    const adm = await sesion('adm.norte@clinica.com');
    const a = await post('/cierres', { sedeId: c.sede('Sede Norte'), fecha: '2026-12-28', motivo: 'Inventario' }, { token: adm });
    expect(a.status).toBe(200);
    const b = await post('/cierres', { sedeId: c.sede('Sede Sur'), fecha: '2026-12-28', motivo: 'Inventario' }, { token: adm });
    expect(b.status).toBe(403);
    const f = await post('/festivos', { fecha: '2027-01-06', nombre: 'Reyes' }, { token: adm });
    expect(f.status).toBe(403);
    expect(await sql(`SELECT 1 FROM festivo WHERE fecha = '2027-01-06'`)).toHaveLength(0);
    expect((await auditoria(`resultado = 'Denegado' AND accion IN ('Registro de cierre de sede','Registro de festivo')`)).length).toBe(2);
  });
});

describe('HU-2.5 Valores congelados al cambiar parámetros (V7) @inc2', () => {
  let laura: string;
  const guardar = async (cambios: Record<string, number | number[]>) => {
    laura = await sesion('laura@clinica.com');
    const v = (await get('/parametros', { token: laura })).body.version;
    return put('/parametros', { version: v, cambios }, { token: laura });
  };
  beforeEach(async () => {
    await reiniciar();
    await fijarReloj('2026-12-15T10:00:00');
  });
  afterAll(cerrarBd);

  /** Pago sin respuesta de la pasarela que queda En verificación desde la hora dada (hh:mm:ss del 15/12). */
  async function enVerificacion(correo: string, turnoHora: string, desde: string) {
    const tk = await sesion(correo);
    const [t] = await crearTurnos(correo.startsWith('ana') ? 'Núñez' : 'Ortiz', 'Sede Norte', 'Dermatología', [turnoHora]);
    const ret = (await retener(tk, t)).body.id;
    await pasarela.control({ sinRespuesta: true });
    const p = await pagar(tk, ret, TARJETA.aprobada);
    await pasarela.control({ sinRespuesta: false });
    expect(p.body.estado).toBe('En verificación');
    await sql(`UPDATE pago SET verificacion_desde = ($2::timestamp AT TIME ZONE 'America/Bogota') WHERE id = $1`, [p.body.id, `2026-12-15T${desde}`]);
    return { pagoId: p.body.id as string, turno: t };
  }
  let dia = 20;
  const intentarRetener = async (correo: string, hora: string) => {
    await fijarReloj(`2026-12-15T${hora}`);
    dia++;
    const [t] = await crearTurnos('Peña', 'Sede Norte', 'Dermatología', [`2026-12-${dia}T09:00`]);
    return retener(await sesion(correo), t);
  };

  it('TC-2.5-10 (API) Conservar la ventana de cancelación congelada al subir PAR-10 y PAR-15 a 48 h @P1', async () => {
    const [a, b] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-30T09:00', '2026-12-30T10:00']);
    const ana = await sesion('ana@correo.com');
    const x = await citaPagada(ana, a);
    expect((await guardar({ 'PAR-10': 48, 'PAR-15': 48 })).body.mensaje).toBe(T.parametrosGuardados);
    expect((await get(`/citas/${x.citaId}`, { token: ana })).body.cancelacion).toBe('Cancelación gratuita hasta el 29/12/2026 a las 09:00');
    expect((await get('/mis-citas', { token: ana })).body.citas[0].cancelacion).toBe('Cancelación gratuita hasta el 29/12/2026 a las 09:00');
    const luis = await sesion('luis@correo.com');
    const y = await citaPagada(luis, b);
    expect((await get(`/citas/${y.citaId}`, { token: luis })).body.cancelacion).toBe('Cancelación gratuita hasta el 28/12/2026 a las 10:00');
    await guardar({ 'PAR-10': 24, 'PAR-15': 24 });
  });

  it('TC-2.5-13 (API) Conservar la ventana de un pago en verificación al subir PAR-08 (a) a 60 min @P1', async () => {
    await fijarReloj('2026-12-15T09:59:50');
    await enVerificacion('ana@correo.com', '2026-12-18T09:00', '10:00:00');
    await fijarReloj('2026-12-15T10:05:00');
    expect((await guardar({ 'PAR-08a': 60, 'PAR-04': 120 })).body.mensaje).toBe(T.parametrosGuardados);
    await fijarReloj('2026-12-15T10:05:50');
    await enVerificacion('luis@correo.com', '2026-12-18T10:00', '10:06:00');
    expect((await sql(`SELECT ventana_min FROM pago ORDER BY creado_en`)).map((x) => x.ventana_min)).toEqual([30, 60]);
    await fijarReloj('2026-12-15T10:29:59');
    expect((await get('/mis-citas', { token: await sesion('ana@correo.com') })).body.citas[0]?.estadoVisible).toBe(T.pagoEnVerificacion);
    await fijarReloj('2026-12-15T10:30:00');
    const ana = await sesion('ana@correo.com');
    expect((await get('/mis-citas', { token: ana })).body.citas.filter((c: any) => c.estadoVisible === T.pagoEnVerificacion)).toEqual([]);
    expect((await get('/mis-citas?pestana=historial', { token: ana })).body.citas[0].estadoVisible).toBe(T.verificandoPago);
    const l1 = await intentarRetener('luis@correo.com', '11:05:59');
    expect(l1.status).toBe(409);
    expect(l1.body.mensaje).toBe(T.pagoEnVerificacionBloquea(60));
    expect((await intentarRetener('luis@correo.com', '11:06:00')).status).toBe(201);
    await guardar({ 'PAR-08a': 30, 'PAR-04': 60 });
  });

  it('TC-2.5-12 Conservar la ventana de un pago en verificación al bajar PAR-08 (a) a 15 min @P1', async () => {
    await fijarReloj('2026-12-15T09:59:50');
    await enVerificacion('ana@correo.com', '2026-12-18T09:00', '10:00:00');
    await fijarReloj('2026-12-15T10:05:00');
    expect((await guardar({ 'PAR-08a': 15 })).body.mensaje).toBe(T.parametrosGuardados);
    await fijarReloj('2026-12-15T10:05:50');
    await enVerificacion('luis@correo.com', '2026-12-18T10:00', '10:06:00');
    expect((await sql(`SELECT ventana_min FROM pago ORDER BY creado_en`)).map((x) => x.ventana_min)).toEqual([30, 15]);
    const l1 = await intentarRetener('luis@correo.com', '10:20:59');
    expect(l1.status).toBe(409);
    expect(l1.body.mensaje).toBe(T.pagoEnVerificacionBloquea(15));
    expect((await intentarRetener('luis@correo.com', '10:21:00')).status).toBe(201);
    const a1 = await intentarRetener('ana@correo.com', '10:29:59');
    expect(a1.status).toBe(409);
    expect(a1.body.mensaje).toBe(T.pagoEnVerificacionBloquea(30));
    expect((await intentarRetener('ana@correo.com', '10:30:00')).status).toBe(201);
    await guardar({ 'PAR-08a': 30 });
  });

  it('TC-2.5-14 Aplicar el nuevo horario de consultas intermedias a pagos ya en verificación @P1', async () => {
    await fijarReloj('2026-12-15T09:59:50');
    const { pagoId } = await enVerificacion('ana@correo.com', '2026-12-28T09:00', '10:00:00');
    await fijarReloj('2026-12-15T11:00:00');
    expect((await guardar({ 'PAR-08c': 4 })).status).toBe(200);
    for (const h of ['14:00:30', '18:00:30', '20:00:30', '22:01:00']) await fijarReloj(`2026-12-15T${h}`);
    const corridas = await sql(
      `SELECT to_char(ejecutar_en AT TIME ZONE 'America/Bogota', 'HH24:MI') AS h FROM trabajo
       WHERE tipo = 'pago.intermedia' AND payload->>'id' = $1 AND estado = 'hecho' ORDER BY ejecutar_en`,
      [pagoId],
    );
    expect(corridas.map((x) => x.h)).toEqual(['14:00', '18:00', '22:00']);
    await guardar({ 'PAR-08c': 6 });
  });

  it('TC-2.5-15 Conservar la duración de una retención activa al cambiar PAR-01 @P1', async () => {
    const [a, b] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00', '2026-12-18T10:00']);
    const ana = await sesion('ana@correo.com');
    const ret = (await retener(ana, a)).body.id;
    await fijarReloj('2026-12-15T10:01:00');
    expect((await guardar({ 'PAR-01': 15 })).body.mensaje).toBe(T.parametrosGuardados);
    await fijarReloj('2026-12-15T10:09:59');
    expect((await get(`/retenciones/${ret}`, { token: await sesion('ana@correo.com') })).body.estado).toBe('activa');
    await fijarReloj('2026-12-15T10:10:00');
    expect((await get(`/retenciones/${ret}`, { token: await sesion('ana@correo.com') })).body.estado).toBe('expirada');
    await fijarReloj('2026-12-15T10:11:00');
    const l = await retener(await sesion('luis@correo.com'), b);
    expect(l.body.venceA).toBe('10:26');
    await guardar({ 'PAR-01': 10 });
  });

  it('TC-2.5-16 Conservar los intentos de una retención activa al cambiar PAR-09 @P1', async () => {
    const [a, b] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00', '2026-12-18T10:00']);
    const ana = await sesion('ana@correo.com');
    const ret = (await retener(ana, a)).body.id;
    await fijarReloj('2026-12-15T10:01:00');
    await guardar({ 'PAR-09': 1 });
    const ana2 = await sesion('ana@correo.com');
    const p1 = await pagar(ana2, ret, TARJETA.fondos);
    expect(p1.body.intentosRestantes).toBe(2);
    const p2 = await pagar(ana2, ret, TARJETA.fondos);
    expect(p2.body.intentosRestantes).toBe(1);
    const p3 = await pagar(ana2, ret, TARJETA.aprobada);
    expect(p3.body.estado).toBe('Aprobado');
    expect((await sql(`SELECT estado FROM cita WHERE retencion_id = $1`, [ret]))[0].estado).toBe('Confirmada');
    const luis = await sesion('luis@correo.com');
    const rl = (await retener(luis, b)).body.id;
    await pagar(luis, rl, TARJETA.fondos);
    const v = await get(`/retenciones/${rl}`, { token: luis });
    expect(v.body.estado).toBe('expirada');
    expect(v.body.mensaje ?? v.body.pago?.mensaje).toBe(T.pagoFallidoLiberado);
    await guardar({ 'PAR-09': 3 });
  });

  it('TC-2.5-19 Conservar PAR-31 de una retención activa (desafío de 5 min) @P1', async () => {
    const [a] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const ana = await sesion('ana@correo.com');
    const ret = (await retener(ana, a)).body.id;
    await fijarReloj('2026-12-15T10:01:00');
    await guardar({ 'PAR-31': 2 });
    await fijarReloj('2026-12-15T10:02:00');
    const ana2 = await sesion('ana@correo.com');
    const p = await pagar(ana2, ret, TARJETA.tresDS);
    expect(p.body.estado).toBe('En autenticación');
    for (const h of ['10:04:00', '10:06:59']) {
      await fijarReloj(`2026-12-15T${h}`);
      expect((await sql(`SELECT estado FROM pago WHERE id = $1`, [p.body.id]))[0].estado, h).toBe('En autenticación');
    }
    await fijarReloj('2026-12-15T10:07:00');
    const g = await get(`/retenciones/${ret}`, { token: ana2 });
    expect(g.body.estado).toBe('activa');
    expect(g.body.venceA).toBe('10:10');
    expect(g.body.pago.mensaje).toContain(T.bancoNoConfirmo);
    await guardar({ 'PAR-31': 5 });
  });

  it('TC-2.5-20 Conservar PAR-07 de una retención activa (10 s con demora de 8 s) @P1', async () => {
    const [a] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const ana = await sesion('ana@correo.com');
    const ret = (await retener(ana, a)).body.id;
    await fijarReloj('2026-12-15T10:01:00');
    await guardar({ 'PAR-07': 5 });
    await fijarReloj('2026-12-15T10:02:00');
    await pasarela.control({ demoraMs: 8000 });
    const p = await pagar(await sesion('ana@correo.com'), ret, TARJETA.aprobada);
    await pasarela.control({ demoraMs: 0 });
    expect(p.body.estado).toBe('Aprobado');
    expect((await sql(`SELECT estado FROM cita WHERE retencion_id = $1`, [ret]))[0].estado).toBe('Confirmada');
    await guardar({ 'PAR-07': 10 });
  }, 40_000);
});
