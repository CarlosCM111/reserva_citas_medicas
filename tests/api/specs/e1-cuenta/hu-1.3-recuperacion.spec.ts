import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { T } from '@medireserva/mensajes';
import { auditoria, cerrarBd, correosPara, get, idUsuario, ipNueva, login, p95, post, reiniciar, sesion, sql, tiempoServidor, tokenDe, totp } from '../../soporte/cliente';

describe('HU-1.3 Recuperación de contraseña y reinicio de MFA @inc1', () => {
  beforeEach(reiniciar);
  afterAll(cerrarBd);

  it('TC-1.3-01 Responder de forma neutra a correos existentes e inexistentes @P2 @manual-api', async () => {
    const a: number[] = [];
    const b: number[] = [];
    for (let i = 0; i < 20; i++) {
      const x = await post('/recuperacion', { correo: 'ana@correo.com' }, { ip: ipNueva() });
      const y = await post('/recuperacion', { correo: 'fantasma@correo.com' }, { ip: ipNueva() });
      expect(x.status).toBe(y.status);
      expect(x.body.mensaje).toBe(T.recuperacionNeutra);
      expect(y.body.mensaje).toBe(T.recuperacionNeutra);
      a.push(tiempoServidor(x));
      b.push(tiempoServidor(y));
    }
    expect(Math.abs(p95(a) - p95(b))).toBeLessThanOrEqual(100);
    expect((await correosPara('ana@correo.com')).filter((m) => m.Subject === T.asuntoRecuperacion).length).toBeGreaterThan(0);
    expect(await correosPara('fantasma@correo.com')).toHaveLength(0);
  });

  it('TC-1.3-05 Exigir TOTP al personal interno tras restablecer la contraseña @P2 @manual-api', async () => {
    await post('/recuperacion', { correo: 'dr.nunez@clinica.com' }, { ip: ipNueva() });
    const [m] = (await correosPara('dr.nunez@clinica.com')).filter((x) => x.Subject === T.asuntoRecuperacion);
    const token = tokenDe(m.Text, '/restablecer?token');
    expect((await post(`/recuperacion/${token}`, { clave: 'Nueva2026Nunez' })).status).toBe(200);
    const r = await login('dr.nunez@clinica.com', 'Nueva2026Nunez', { ip: ipNueva() });
    expect(r.body.paso).toBe('totp');
    expect(r.body.token).toBeUndefined();
    const malo = await post('/sesion/totp', { desafio: r.body.desafio, codigo: '000000' });
    expect(malo.status).toBeGreaterThanOrEqual(400);
    const r2 = await login('dr.nunez@clinica.com', 'Nueva2026Nunez', { ip: ipNueva() });
    const ok = await post('/sesion/totp', { desafio: r2.body.desafio, codigo: await totp('dr.nunez@clinica.com') });
    expect(ok.status).toBe(200);
    expect((await sql(`SELECT mfa_activa FROM usuario WHERE correo = 'dr.nunez@clinica.com'`))[0].mfa_activa).toBe(true);
  });

  it('TC-1.3-07 Impedir que el solicitante apruebe su propio reinicio de MFA @P2 @manual-api', async () => {
    const laura = await sesion('laura@clinica.com');
    const nunez = await idUsuario('dr.nunez@clinica.com');
    const s = await post('/admin/mfa-reinicios', { usuarioId: nunez, documento: 'CC 79555111', verificadoPor: 'videollamada', motivo: 'Pérdida del celular' }, { token: laura });
    expect(s.status).toBe(201);
    const r = await post(`/admin/mfa-reinicios/${s.body.id}/aprobar`, {}, { token: laura });
    expect(r.status).toBe(409);
    expect(r.body.mensaje).toBe(T.reinicioPropio);
    expect((await sql(`SELECT mfa_activa FROM usuario WHERE id = $1`, [nunez]))[0].mfa_activa).toBe(true);
    const ev = await auditoria(`accion = 'Aprobación de reinicio de MFA' AND resultado = 'Rechazado'`);
    expect(ev).toHaveLength(1);
  });

  it('TC-1.3-08 Impedir el reinicio sin verificación de identidad registrada @P2 @manual-api', async () => {
    const laura = await sesion('laura@clinica.com');
    const r = await post('/admin/mfa-reinicios', { usuarioId: await idUsuario('dr.nunez@clinica.com'), documento: '', verificadoPor: '', motivo: '' }, { token: laura });
    expect(r.status).toBe(400);
    expect(r.body.mensaje).toBe(T.reinicioSinVerificacion);
    expect(await sql(`SELECT 1 FROM aprobacion_mfa`)).toHaveLength(0);
  });

  it('TC-1.3-04 Invalidar un enlace anterior al pedir uno nuevo (verificación por API) @P2 @manual-api', async () => {
    await post('/qa/reloj', { fijar: '2026-12-15T09:00:00' });
    await post('/recuperacion', { correo: 'ana@correo.com' }, { ip: ipNueva() });
    await post('/qa/reloj', { fijar: '2026-12-15T09:05:00' });
    await post('/recuperacion', { correo: 'ana@correo.com' }, { ip: ipNueva() });
    const ms = (await correosPara('ana@correo.com')).filter((x) => x.Subject === T.asuntoRecuperacion);
    const [e1, e2] = ms.map((m) => tokenDe(m.Text, '/restablecer?token'));
    const r1 = await get(`/recuperacion/${e1}`);
    expect(r1.status).toBe(400);
    expect(r1.body.mensaje).toBe(T.enlaceInvalido);
    expect((await get(`/recuperacion/${e2}`)).status).toBe(200);
  });
});
