import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { msg, T } from '@medireserva/mensajes';
import { cerrarBd, citaPagada, correosPara, crearTurnos, fijarReloj, get, login, mensajesCanal, pasarela, post, procesarTrabajos, reiniciar, sesion, sql, TARJETA, pagar, retener } from '../../soporte/cliente';

const NUEVO = '+573019876543';
const usuario = async () => (await sql(`SELECT * FROM usuario WHERE correo = 'ana@correo.com'`))[0];

describe('HU-1.6 Ejercer derechos sobre mis datos personales @inc5', () => {
  let ana: string;
  beforeEach(async () => {
    await reiniciar();
    await fijarReloj('2026-12-15T10:00:00');
    ana = await sesion('ana@correo.com');
  });
  afterAll(cerrarBd);

  it('TC-1.6-01 Cambiar el celular confirmándolo con código @P2', async () => {
    await sql(`UPDATE usuario SET whatsapp_activo = true WHERE correo = 'ana@correo.com'`);
    const r = await post('/celular/codigo', { canal: 'sms', celular: '+57 301 987 6543' }, { token: ana });
    expect(r.body.enviado).toBe(true);
    expect((await usuario()).celular_e164).toBe('+573001234567');
    const [m] = await mensajesCanal('sms', NUEVO);
    const v = await post('/celular/verificar', { codigo: m.codigo }, { token: ana });
    expect(v.status).toBe(200);
    expect((await usuario()).celular_e164).toBe(NUEVO);
    const [aud] = await sql(`SELECT antes, despues FROM auditoria WHERE accion = 'Cambio de celular'`);
    expect(aud.antes.celular_e164).toBe('+573001234567');
    expect(aud.despues.celular_e164).toBe(NUEVO);
    // La siguiente notificación (cancelación de una cita) usa el número nuevo
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const c = await citaPagada(ana, t);
    await post(`/citas/${c.citaId}/cancelar`, {}, { token: ana });
    const [w] = await sql(`SELECT destino FROM notificacion WHERE cita_id = $1 AND canal = 'whatsapp' AND plantilla = 'cancelacion'`, [c.citaId]);
    expect(w.destino).toBe(NUEVO);
  });

  it('TC-1.6-02 Conservar el celular anterior si el código es errado 3 veces @P2', async () => {
    await post('/celular/codigo', { canal: 'sms', celular: '+57 301 987 6543' }, { token: ana });
    const respuestas = [];
    for (const codigo of ['111111', '222222', '333333']) respuestas.push(await post('/celular/verificar', { codigo }, { token: ana }));
    expect(respuestas.map((r) => r.body.mensaje)).toEqual([T.codigoIncorrecto, T.codigoIncorrecto, T.codigoInvalido]);
    const [m] = await mensajesCanal('sms', NUEVO);
    expect((await post('/celular/verificar', { codigo: m.codigo }, { token: ana })).status).toBe(400);
    expect((await usuario()).celular_e164).toBe('+573001234567');
  });

  it('TC-1.6-03 Entregar la copia de datos en PDF y JSON dentro de 10 días hábiles @P2', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const c = await citaPagada(ana, t);
    const r = await post('/mis-datos/copia', {}, { token: ana });
    expect(r.status).toBe(201);
    expect(r.body.fechaLimite).toBe('30/12/2026');
    expect(r.body.mensaje).toBe(T.copiaSolicitada('30/12/2026'));
    const j = await get(`/mis-datos/copia/${r.body.id}/json`, { token: ana });
    expect(j.status).toBe(200);
    expect(j.body.perfil).toMatchObject({ nombres: 'Ana', correo: 'ana@correo.com', celular: '+573001234567' });
    expect(j.body.citas.map((x: any) => x.codigo)).toContain(c.codigo);
    expect(Array.isArray(j.body.consentimientos)).toBe(true);
    const p = await get(`/mis-datos/copia/${r.body.id}/pdf`, { token: ana });
    expect(p.headers.get('content-type')).toContain('application/pdf');
    expect(String(p.body).startsWith('%PDF')).toBe(true);
    await procesarTrabajos();
    const correos = await correosPara('ana@correo.com', 1);
    expect(correos.some((x) => x.Subject === T.asuntoCopiaDatos)).toBe(true);
    // Otro paciente no puede descargarla
    const luis = await sesion('luis@correo.com');
    expect((await get(`/mis-datos/copia/${r.body.id}/json`, { token: luis })).status).toBe(403);
  });

  it('TC-1.6-04 Bloquear la supresión con una cita Confirmada futura @P2', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-20T09:00']);
    await citaPagada(ana, t);
    const r = await post('/mis-datos/supresion', { confirmar: true }, { token: ana });
    expect(r.status).toBe(409);
    expect(r.body.mensaje).toBe(T.cancelaCitasAntes);
    expect((await usuario()).activo).toBe(true);
  });

  it('TC-1.6-05 Bloquear la supresión con una cita en Reprogramación requerida @P2', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-20T09:00']);
    const c = await citaPagada(ana, t);
    await sql(`UPDATE cita SET estado = 'Reprogramación requerida' WHERE id = $1`, [c.citaId]);
    const r = await post('/mis-datos/supresion', { confirmar: true }, { token: ana });
    expect(r.body.mensaje).toBe(T.cancelaCitasAntes);
    expect((await usuario()).activo).toBe(true);
  });

  it('TC-1.6-06 Bloquear la supresión con dinero en curso @P2', async () => {
    // 1) Pago en verificación (la pasarela no responde)
    const [t1, t2] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-20T09:00', '2026-12-21T09:00']);
    const luis = await sesion('luis@correo.com');
    await pasarela.control({ sinRespuesta: true });
    const r = await retener(luis, t1);
    await pagar(luis, r.body.id, TARJETA.aprobada);
    await pasarela.control({ sinRespuesta: false });
    const a = await post('/mis-datos/supresion', { confirmar: true }, { token: luis });
    expect(a.body.mensaje).toBe(T.pagoVerificacionSupresion);
    // 2) Reembolso pendiente de 85.000 COP
    const c = await citaPagada(ana, t2);
    await post(`/citas/${c.citaId}/cancelar`, {}, { token: ana });
    await sql(`UPDATE reembolso SET estado = 'Reembolso pendiente'`);
    const b = await post('/mis-datos/supresion', { confirmar: true }, { token: ana });
    expect(b.body.mensaje).toBe(T.devolucionEnCursoSupresion('85.000 COP'));
    expect(b.body.mensaje).toBe('Tienes una devolución en curso de 85.000 COP. Podrás eliminar tu cuenta cuando termine');
    // 3) Reembolso fallido
    await sql(`UPDATE reembolso SET estado = 'Reembolso fallido'`);
    const f = await post('/mis-datos/supresion', { confirmar: true }, { token: ana });
    expect(f.body.mensaje).toBe(T.devolucionFallidaSupresion);
    expect((await sql(`SELECT count(*)::int n FROM usuario WHERE correo IN ('ana@correo.com','luis@correo.com') AND activo`))[0].n).toBe(2);
  });

  it('TC-1.6-07 Suprimir la cuenta y conservar pagos y auditoría bloqueados @P2', async () => {
    const [t1, t2] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-15T11:00', '2026-12-15T11:20']);
    const c1 = await citaPagada(ana, t1);
    await sql(`UPDATE cita SET estado = 'Atendida' WHERE id = $1`, [c1.citaId]);
    const c2 = await citaPagada(ana, t2).catch(() => null);
    if (c2) await sql(`UPDATE cita SET estado = 'Atendida' WHERE id = $1`, [c2.citaId]);
    const id = (await usuario()).id;
    const pagosAntes = await sql(`SELECT id, monto, referencia FROM pago WHERE paciente_id = $1 ORDER BY id`, [id]);
    const audAntes = (await sql(`SELECT count(*)::int n FROM auditoria WHERE usuario_id = $1`, [id]))[0].n;
    const sinConfirmar = await post('/mis-datos/supresion', {}, { token: ana });
    expect(sinConfirmar.body.requiereConfirmar).toBe(true);
    const r = await post('/mis-datos/supresion', { confirmar: true }, { token: ana });
    expect(r.status).toBe(200);
    expect(r.body.mensaje).toBe(T.cuentaEliminada);
    expect((await login('ana@correo.com', 'Medi2026Seg')).status).not.toBe(200);
    const [u] = await sql(`SELECT nombres, apellidos, correo, celular_e164, documento_original, activo, anonimizado FROM usuario WHERE id = $1`, [id]);
    expect(u).toMatchObject({ nombres: 'Titular', apellidos: 'suprimido', celular_e164: null, activo: false, anonimizado: true });
    expect(u.correo).not.toContain('ana');
    expect(u.documento_original).not.toBe('1020304050');
    const pagos = await sql(`SELECT id, monto, referencia, bloqueado_legal FROM pago WHERE paciente_id = $1 ORDER BY id`, [id]);
    expect(pagos.map((p) => ({ id: p.id, monto: p.monto, referencia: p.referencia }))).toEqual(pagosAntes);
    expect(pagos.every((p) => p.bloqueado_legal)).toBe(true);
    expect((await sql(`SELECT count(*)::int n FROM auditoria WHERE usuario_id = $1`, [id]))[0].n).toBeGreaterThan(audAntes);
    expect(await sql(`SELECT 1 FROM auditoria WHERE accion = 'Supresión de cuenta' AND resultado = 'Éxito'`)).toHaveLength(1);
    expect((await get('/yo', { token: ana })).status).toBe(401);
  });

  it('TC-1.6-08 Responder "Ese ya es tu número" al escribir el mismo celular en otro formato @P2', async () => {
    const antes = (await mensajesCanal('sms', '+573001234567')).length;
    const r = await post('/celular/codigo', { canal: 'sms', celular: '(300) 123-4567' }, { token: ana });
    expect(r.status).toBe(400);
    expect(r.body.mensaje).toBe(msg('MSG-30'));
    expect(r.body.mensaje).toBe('Ese ya es tu número');
    expect((await mensajesCanal('sms', '+573001234567')).length).toBe(antes);
    expect((await sql(`SELECT count(*)::int n FROM envio_codigo WHERE numero = '+573001234567'`))[0].n).toBe(0);
    expect((await usuario()).celular_e164).toBe('+573001234567');
  });
});
