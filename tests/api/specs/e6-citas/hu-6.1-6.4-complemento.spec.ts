/**
 * Casos de HU-6.1 y HU-6.4 que la Fase 3 dejó manuales o sin prueba (automatización V7).
 * Los casos de pantalla de "Mis citas" (TC-6.1-01 a 08) están en tests/e2e/specs/e6-citas/hu-6.1-mis-citas.spec.ts.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { formatoCOP, T } from '@medireserva/mensajes';
import {
  auditoria,
  cerrarBd,
  citaPagada,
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
} from '../../soporte/cliente';

const txDe = async (pagoId: string) => (await pasarela.transacciones()).find((t) => t.referencia === `REF-${pagoId}`);
const reembolsoDe = async (pagoId: string) => (await sql(`SELECT * FROM reembolso WHERE pago_id = $1`, [pagoId]))[0];

/**
 * Éxito tardío fuera de la ventana: pago En verificación desde las 10:00 y aprobado a las 10:40.
 * La cita queda Expirada con cobro y se inicia el reembolso a la transacción original (T0 = 15/12 10:40).
 */
async function exitoTardioReembolsado() {
  const ana = await sesion('ana@correo.com');
  const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
  const ret = (await retener(ana, t)).body.id;
  await pasarela.control({ sinRespuesta: true });
  const p = await pagar(ana, ret, '4242424242424242');
  await pasarela.control({ sinRespuesta: false });
  expect(p.body.estado).toBe('En verificación');
  await sql(`UPDATE pago SET verificacion_desde = ('2026-12-15T10:00:00'::timestamp AT TIME ZONE 'America/Bogota') WHERE id = $1`, [p.body.id]);
  await fijarReloj('2026-12-15T10:40:00');
  await pasarela.forzar((await txDe(p.body.id)).id, { estado: 'APPROVED', webhook: true, marcaTiempo: await marcaSimulada() });
  const r = await reembolsoDe(p.body.id);
  expect(r).toBeTruthy();
  return { pagoId: p.body.id as string, reembolsoId: r.id as string, tx: await txDe(p.body.id) };
}
const historialAna = async () => (await get('/mis-citas?pestana=historial', { token: await sesion('ana@correo.com') })).body.citas[0];

describe('HU-6.1 Mis citas (V7, parte API) @inc4', () => {
  beforeEach(async () => {
    await reiniciar();
    await fijarReloj('2026-12-15T10:00:00');
  });
  afterAll(cerrarBd);

  it('TC-6.1-09 Impedir ver las citas de otro paciente por API: 403 auditado @P2 @seguridad', async () => {
    const ana = await sesion('ana@correo.com');
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    await citaPagada(ana, t);
    const idAna = await idUsuario('ana@correo.com');
    const luis = await sesion('luis@correo.com');
    const r = await get(`/pacientes/${idAna}/citas`, { token: luis });
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.body)).not.toContain('MR-');
    const a = await auditoria(`accion = 'Consulta de citas de paciente' AND entidad_id = $1`, [idAna]);
    expect(a.at(-1)).toMatchObject({ resultado: 'Denegado', usuario_id: await idUsuario('luis@correo.com') });
    // La propia consulta de Ana sí responde
    expect((await get(`/pacientes/${idAna}/citas`, { token: ana })).status).toBe(200);
  });
});

describe('HU-6.4 Reembolsos (V7) @inc4', () => {
  beforeEach(async () => {
    await reiniciar();
    await fijarReloj('2026-12-15T10:00:00');
  });
  afterAll(cerrarBd);

  it('TC-6.4-02 Pasar a gestión manual tras 3 reintentos fallidos (T0, +1 h, +24 h y +72 h) @P1', async () => {
    await pasarela.control({ reembolsoFalla: true });
    const { reembolsoId, tx } = await exitoTardioReembolsado();
    for (const h of ['2026-12-15T11:40:00', '2026-12-16T10:40:00']) {
      await fijarReloj(h);
      expect((await sql(`SELECT estado FROM reembolso WHERE id = $1`, [reembolsoId]))[0].estado, h).toBe('Reembolso pendiente');
    }
    await fijarReloj('2026-12-18T10:39:00');
    expect((await sql(`SELECT intentos FROM reembolso WHERE id = $1`, [reembolsoId]))[0].intentos).toBe(3);
    await fijarReloj('2026-12-18T10:40:30');
    const r = (await sql(`SELECT * FROM reembolso WHERE id = $1`, [reembolsoId]))[0];
    expect(r).toMatchObject({ estado: 'Reembolso fallido', intentos: 4 });
    // Los 4 intentos con la misma llave contra la transacción original; ninguno se registró en la pasarela
    const t = (await pasarela.transacciones()).find((x) => x.id === tx.id);
    expect(t.reembolsos).toHaveLength(0);
    expect((await sql(`SELECT count(*)::int n FROM alerta WHERE tipo = 'reembolso_fallido' AND clave = $1`, [reembolsoId]))[0].n).toBe(1);
    await pasarela.control({ reembolsoFalla: false });
    const laura = await sesion('laura@clinica.com');
    const bandeja = await get('/admin/reembolsos', { token: laura });
    expect(bandeja.body.titulo).toBe('Reembolsos pendientes de gestión manual');
    expect(bandeja.body.casos.map((x: any) => x.id)).toContain(reembolsoId);
    expect((await correosPara('ana@correo.com')).some((m) => m.Text.includes(T.devolucionFallida))).toBe(true);
    const h = await historialAna();
    expect(h.estadoVisible).toBe(T.pagoDevuelto);
    expect(h.detalle).toBe(T.teContactaremos);
  }, 60_000);

  it('TC-6.4-04 Ignorar un destino alternativo en la petición; se reembolsa a la transacción original y queda auditado @P1 @seguridad', async () => {
    const ana = await sesion('ana@correo.com');
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const x = await citaPagada(ana, t);
    const r = await post(`/citas/${x.citaId}/cancelar`, { tarjeta: '5555555555554444', cuenta: '123-456' }, { token: ana });
    expect(r.status).toBe(200);
    await procesarTrabajos();
    const re = await reembolsoDe(x.pagoId);
    expect(re).toMatchObject({ estado: 'Reembolsado', monto: 85000 });
    const tx = await txDe(x.pagoId);
    expect(tx.reembolsos).toEqual([expect.objectContaining({ monto: 85000 })]);
    const a = await auditoria(`accion = 'Intento de cambiar el destino del reembolso' AND entidad_id = $1`, [x.citaId]);
    expect(a).toHaveLength(1);
    expect(a[0].resultado).toBe('Rechazado');
    expect(a[0].detalle.campos).toEqual(['tarjeta', 'cuenta']);
    // El dato enviado no se guarda en ninguna parte de la auditoría
    expect(JSON.stringify(await auditoria('true'))).not.toMatch(/5555555555554444|123-456/);
  });

  it('TC-6.4-05 Registrar un reembolso manual con soporte: Reembolsado "Manual", auditado y Ana ve "Devuelto" @P1', async () => {
    await pasarela.control({ reembolsoFalla: true });
    const { reembolsoId } = await exitoTardioReembolsado();
    for (const h of ['2026-12-15T11:40:30', '2026-12-16T10:40:30', '2026-12-18T10:40:30']) await fijarReloj(h);
    await pasarela.control({ reembolsoFalla: false });
    expect((await sql(`SELECT estado FROM reembolso WHERE id = $1`, [reembolsoId]))[0].estado).toBe('Reembolso fallido');
    const laura = await sesion('laura@clinica.com');
    // Un destino incluido en la petición manual también se ignora
    const m = await post(`/admin/reembolsos/${reembolsoId}/manual`, { soporte: 'soporte_0912.pdf', cuenta: '123-456' }, { token: laura });
    expect(m.status).toBe(200);
    expect(m.body).toEqual({ estado: 'Reembolsado', anotacion: 'Manual' });
    expect((await sql(`SELECT estado, manual, soporte FROM reembolso WHERE id = $1`, [reembolsoId]))[0]).toEqual({ estado: 'Reembolsado', manual: true, soporte: 'soporte_0912.pdf' });
    const a = (await auditoria(`accion = 'Reembolso manual' AND entidad_id = $1`, [reembolsoId]))[0];
    expect(a.usuario_id).toBe(await idUsuario('laura@clinica.com'));
    expect(a.despues).toMatchObject({ estado: 'Reembolsado', anotacion: 'Manual', soporte: 'soporte_0912.pdf' });
    expect(a.hora_sede).toMatch(/^18\/12\/2026 /);
    expect((await historialAna()).detalle).toBe(T.devuelto);
    // Un paciente no puede registrarlo
    expect((await post(`/admin/reembolsos/${reembolsoId}/manual`, { soporte: 'x.pdf' }, { token: await sesion('ana@correo.com') })).status).toBe(403);
  }, 60_000);

  it('TC-6.4-06 Fecha máxima en días hábiles sin fines de semana ni festivos: 22/12 → 07/01/2027; 15/12 → 30/12/2026 @P1', async () => {
    const casos: [string, string][] = [
      ['2026-12-15T10:00:00', '30/12/2026'],
      ['2026-12-22T10:00:00', '07/01/2027'],
    ];
    for (const [ahora, fecha] of casos) {
      await reiniciar();
      await fijarReloj('2026-12-15T09:00:00');
      const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-28T09:00']);
      const x = await citaPagada(await sesion('ana@correo.com'), t);
      await fijarReloj(ahora);
      expect((await post(`/citas/${x.citaId}/cancelar`, {}, { token: await sesion('ana@correo.com') })).status).toBe(200);
      const [r] = await sql(`SELECT to_char(fecha_maxima, 'DD/MM/YYYY') f FROM reembolso WHERE pago_id = $1`, [x.pagoId]);
      expect(r.f, ahora).toBe(fecha);
      const correos = await correosPara('ana@correo.com');
      expect(correos.some((m) => m.Text.includes(T.devolucionFechaMaxima(formatoCOP(85000), fecha))), ahora).toBe(true);
    }
  });
});
