/**
 * Casos de HU-1.4 y HU-1.5 que la Fase 3 dejó manuales o sin prueba (automatización V7).
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { T } from '@medireserva/mensajes';
import {
  auditoria,
  catalogo,
  cerrarBd,
  citaPagada,
  correosPara,
  crearTurnos,
  fijarReloj,
  get,
  idUsuario,
  mensajesCanal,
  pacientesDePrueba,
  pagar,
  pasarela,
  post,
  put,
  reiniciar,
  retener,
  sesion,
  sql,
  TARJETA,
} from '../../soporte/cliente';

describe('HU-1.4 Consentimiento de WhatsApp (V7) @inc1', () => {
  beforeEach(async () => {
    await reiniciar();
    await fijarReloj('2026-12-15T10:00:00');
  });
  afterAll(cerrarBd);

  it('TC-1.4-01 Activar WhatsApp con celular verificado: consentimiento y notificación por ambos canales @P3', async () => {
    const ana = await sesion('ana@correo.com');
    const r = await put('/preferencias', { whatsapp: true }, { token: ana });
    expect(r.status).toBe(200);
    expect(r.body.whatsapp).toBe(true);
    const [c] = await sql(`SELECT tipo, canal, otorgado_en, revocado_en FROM consentimiento WHERE usuario_id = $1 AND tipo = 'whatsapp'`, [await idUsuario('ana@correo.com')]);
    expect(c).toMatchObject({ tipo: 'whatsapp', canal: 'whatsapp', revocado_en: null });
    expect(new Date(c.otorgado_en).toISOString()).toBe('2026-12-15T15:00:00.000Z');
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    await citaPagada(ana, t);
    const correos = await correosPara('ana@correo.com', 1);
    expect(correos.some((x) => x.Text.startsWith('Hola Ana'))).toBe(true);
    const wa = await mensajesCanal('whatsapp', '+573001234567');
    expect(wa.length).toBeGreaterThanOrEqual(1);
    expect(wa.at(-1)!.texto).toMatch(/hola Ana/i);
  });

  it('TC-1.4-02 Revocar WhatsApp: queda la revocación y la notificación sale solo por correo @P3', async () => {
    const ana = await sesion('ana@correo.com');
    await put('/preferencias', { whatsapp: true }, { token: ana });
    await fijarReloj('2026-12-15T10:05:00');
    const ana2 = await sesion('ana@correo.com');
    const r = await put('/preferencias', { whatsapp: false }, { token: ana2 });
    expect(r.status).toBe(200);
    const [c] = await sql(`SELECT revocado_en FROM consentimiento WHERE usuario_id = $1 AND tipo = 'whatsapp'`, [await idUsuario('ana@correo.com')]);
    expect(new Date(c.revocado_en).toISOString()).toBe('2026-12-15T15:05:00.000Z');
    const antes = (await mensajesCanal('whatsapp', '+573001234567')).length;
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const x = await citaPagada(ana2, t);
    expect((await correosPara('ana@correo.com', 1)).length).toBeGreaterThanOrEqual(1);
    expect((await mensajesCanal('whatsapp', '+573001234567')).length).toBe(antes);
    expect(await sql(`SELECT canal FROM notificacion WHERE cita_id = $1 AND plantilla = 'comprobante'`, [x.citaId])).toEqual([{ canal: 'correo' }]);
  });
});

describe('HU-1.5 Control de acceso y desactivación de médicos (V7) @inc1', () => {
  let laura: string;
  beforeEach(async () => {
    await reiniciar();
    await fijarReloj('2026-12-15T10:00:00');
    laura = await sesion('laura@clinica.com');
  });
  afterAll(cerrarBd);

  const desactivarNunez = async () => put(`/admin/usuarios/${await idUsuario('dr.nunez@clinica.com')}`, { activo: false }, { token: laura });
  const nunezActivo = async () => (await sql(`SELECT activo FROM usuario WHERE correo = 'dr.nunez@clinica.com'`))[0].activo as boolean;

  it('TC-1.5-04 Responder 403 idéntico para recursos ajenos existentes e inexistentes @P1', async () => {
    const luis = await sesion('luis@correo.com');
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const deLuis = await citaPagada(luis, t);
    const ana = await sesion('ana@correo.com');
    const a = await get(`/citas/${deLuis.citaId}`, { token: ana });
    const b = await get(`/citas/0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b`, { token: ana });
    expect(a.status).toBe(403);
    expect(b.status).toBe(403);
    expect(a.body).toEqual(b.body);
    expect(await auditoria(`accion = 'Consulta de cita' AND resultado = 'Denegado'`)).toHaveLength(2);
  });

  it('TC-1.5-06 Impedir a una recepcionista de Sede Norte bloquear en Sede Sur @P1', async () => {
    const c = await catalogo();
    const rec = await sesion('rec.norte@clinica.com');
    const r = await post('/bloqueos', { medicoId: c.medico('Núñez'), sedeId: c.sede('Sede Sur'), inicio: '2026-12-18T08:00', fin: '2026-12-18T10:00', motivo: 'Prueba' }, { token: rec });
    expect(r.status).toBe(403);
    expect(await sql(`SELECT 1 FROM bloqueo`)).toHaveLength(0);
    expect((await auditoria(`accion = 'Bloqueo de agenda' AND resultado = 'Denegado'`)).length).toBeGreaterThanOrEqual(1);
  });

  it('TC-1.5-07 Impedir desactivar a un médico con 12 citas futuras @P1', async () => {
    const inicios = Array.from({ length: 12 }, (_, i) => `2026-12-${String(16 + Math.floor(i / 4)).padStart(2, '0')}T${String(9 + (i % 4)).padStart(2, '0')}:00`);
    const turnos = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', inicios);
    const tokens = await pacientesDePrueba('desact', turnos.map((_, i) => `+5730055500${String(i).padStart(2, '0')}`));
    for (const [i, t] of turnos.entries()) await citaPagada(tokens[i], t);
    const r = await desactivarNunez();
    expect(r.status).toBe(409);
    expect(r.body.mensaje).toBe(T.medicoConCitas(12));
    expect(r.body.mensaje).toBe('El médico tiene 12 citas futuras. Bloquea su agenda primero para notificar a los pacientes');
    expect(await nunezActivo()).toBe(true);
  });

  it('TC-1.5-08 Mostrar la hora calculada de fin de reservas en curso (10:13:10) @P1', async () => {
    const [a, b] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00', '2026-12-18T09:20']);
    await fijarReloj('2026-12-15T09:56:00');
    expect((await retener(await sesion('ana@correo.com'), a)).status).toBe(201);
    await fijarReloj('2026-12-15T09:58:00');
    expect((await retener(await sesion('luis@correo.com'), b)).status).toBe(201);
    await fijarReloj('2026-12-15T10:00:00');
    laura = await sesion('laura@clinica.com');
    const r = await desactivarNunez();
    expect(r.status).toBe(409);
    expect(r.body.mensaje).toBe('Hay 2 reservas en proceso de pago. Intenta de nuevo después de las 10:13:10');
    expect(await nunezActivo()).toBe(true);
  });

  it('TC-1.5-09 Impedir desactivar con un pago En verificación en su agenda (10:20:00) @P1', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    await fijarReloj('2026-12-15T09:49:50');
    const ana = await sesion('ana@correo.com');
    const ret = (await retener(ana, t)).body.id;
    await pasarela.control({ sinRespuesta: true });
    const p = await pagar(ana, ret, TARJETA.aprobada);
    await pasarela.control({ sinRespuesta: false });
    expect(p.body.estado).toBe('En verificación');
    // La ventana de 30 min empieza a las 09:50:00 (pago iniciado a las 09:49:50 + PAR-07)
    await sql(`UPDATE pago SET verificacion_desde = '2026-12-15T14:50:00Z' WHERE id = $1`, [p.body.id]);
    await fijarReloj('2026-12-15T10:00:00');
    laura = await sesion('laura@clinica.com');
    const r = await desactivarNunez();
    expect(r.status).toBe(409);
    expect(r.body.mensaje).toBe('Hay 1 reserva en proceso de pago. Intenta de nuevo después de las 10:20:00');
    expect(await nunezActivo()).toBe(true);
  });

  it('TC-1.5-12 Mostrar la hora de fin contando la pausa del mantenimiento (04:20:00) @P1', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-21T09:00']);
    await fijarReloj('2026-12-19T23:49:50');
    const ana = await sesion('ana@correo.com');
    const ret = (await retener(ana, t)).body.id;
    await pasarela.control({ sinRespuesta: true });
    const p = await pagar(ana, ret, TARJETA.aprobada);
    await pasarela.control({ sinRespuesta: false });
    expect(p.body.estado).toBe('En verificación');
    await sql(`UPDATE pago SET verificacion_desde = '2026-12-20T04:50:00Z' WHERE id = $1`, [p.body.id]);
    await fijarReloj('2026-12-20T00:05:00');
    laura = await sesion('laura@clinica.com');
    const r = await desactivarNunez();
    expect(r.status).toBe(409);
    expect(r.body.mensaje).toBe('Hay 1 reserva en proceso de pago. Intenta de nuevo después de las 04:20:00');
    expect(await nunezActivo()).toBe(true);
  });
});
