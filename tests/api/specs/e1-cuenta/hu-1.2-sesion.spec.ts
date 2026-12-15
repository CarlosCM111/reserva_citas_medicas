import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { T, msg } from '@medireserva/mensajes';
import { cerrarBd, correosPara, del, fijarReloj, get, ipNueva, login, p95, post, put, registroValido, reiniciar, sql, tiempoServidor } from '../../soporte/cliente';

const ERRADA = 'Errada2026x';
const fallar = (correo: string, ip = ipNueva()) => login(correo, ERRADA, { ip });
const contador = async (correo: string) => (await sql(`SELECT fallos FROM contador_fallos WHERE correo = $1`, [correo]))[0]?.fallos ?? 0;

describe('HU-1.2 Inicio y cierre de sesión @inc1', () => {
  beforeEach(reiniciar);
  afterAll(cerrarBd);

  it('TC-1.2-02 Mostrar el mismo error para correo inexistente y contraseña errada @P1', async () => {
    const a: number[] = [];
    const b: number[] = [];
    for (let i = 0; i < 20; i++) {
      // Correos distintos por envío para que el contador de PAR-22 no exija CAPTCHA
      const x = await login(`noexiste${i}@correo.com`, 'Medi2026Seg', { ip: ipNueva() });
      await sql(`DELETE FROM contador_fallos WHERE correo = 'ana@correo.com'`);
      const y = await login('ana@correo.com', ERRADA, { ip: ipNueva() });
      expect(x.status).toBe(401);
      expect(y.status).toBe(401);
      expect(x.body).toEqual(y.body);
      expect(y.body.mensaje).toBe(T.credencialesIncorrectas);
      a.push(tiempoServidor(x));
      b.push(tiempoServidor(y));
    }
    expect(Math.abs(p95(a) - p95(b))).toBeLessThanOrEqual(100);
  });

  it('TC-1.2-04 Resistir un ataque distribuido sin bloquear a la titular y con 1 sola alerta @P1', async () => {
    for (let i = 0; i < 50; i++) {
      const r = await login('ana@correo.com', `Errada${i}x2026`, { ip: `200.10.0.${i % 20}`, captcha: 'captcha-valido' });
      expect(r.status).toBe(401);
      expect(JSON.stringify(r.body)).not.toMatch(/bloquead/i);
    }
    const ok = await login('ana@correo.com', 'Medi2026Seg', { ip: ipNueva(), captcha: 'captcha-valido' });
    expect(ok.status).toBe(200);
    const alertas = (await correosPara('ana@correo.com')).filter((m) => m.Subject === T.asuntoAlertaFallos);
    expect(alertas).toHaveLength(1);
    expect(alertas[0].Text).toContain('5 intentos fallidos');
  });

  it('TC-1.2-05 Reiniciar el contador en el borde de 15 min sin fallos @P1 @reloj', async () => {
    await fijarReloj('2026-12-15T09:59:00');
    await fallar('ana@correo.com');
    await fijarReloj('2026-12-15T10:00:00');
    await fallar('ana@correo.com');
    await fijarReloj('2026-12-15T10:14:59');
    await fallar('ana@correo.com');
    expect(await contador('ana@correo.com')).toBe(3);
    const cuarto = await login('ana@correo.com', 'Medi2026Seg', { ip: ipNueva() });
    expect(cuarto.status).toBe(400);
    expect(cuarto.body.mensaje).toBe(msg('MSG-03'));

    await reiniciar();
    await fijarReloj('2026-12-15T09:59:00');
    await fallar('ana@correo.com');
    await fijarReloj('2026-12-15T10:00:00');
    await fallar('ana@correo.com');
    await fijarReloj('2026-12-15T10:15:00');
    await fallar('ana@correo.com');
    expect(await contador('ana@correo.com')).toBe(1);
    const sig = await fallar('ana@correo.com');
    expect(sig.status).toBe(401); // sin CAPTCHA
  });

  it('TC-1.2-06 Reiniciar el contador con un inicio de sesión exitoso @P1 @reloj', async () => {
    await fallar('ana@correo.com');
    await fallar('ana@correo.com');
    await fijarReloj('2026-12-15T10:05:00');
    const ok = await login('ana@correo.com', 'Medi2026Seg', { ip: ipNueva() });
    expect(ok.status).toBe(200);
    expect((await del('/sesion', { token: ok.body.token })).status).toBeLessThan(300);
    const r = await fallar('ana@correo.com');
    expect(r.status).toBe(401);
    expect(await contador('ana@correo.com')).toBe(1);
  });

  it('TC-1.2-09 Impedir el acceso con el correo sin verificar @P1', async () => {
    await sql(`UPDATE usuario SET correo_verificado = false WHERE correo = 'luis@correo.com'`);
    const antes = (await sql(`SELECT count(*)::int n FROM sesion`))[0].n;
    const r = await login('luis@correo.com', 'Luis2026Seg', { ip: ipNueva() });
    expect(r.status).toBe(403);
    expect(r.body.mensaje).toBe(T.verificaCorreo);
    expect(r.body.accion).toBe(msg('MSG-04'));
    expect((await sql(`SELECT count(*)::int n FROM sesion`))[0].n).toBe(antes);
  });

  it('TC-1.2-10 Retomar la verificación del celular al iniciar sesión @P1', async () => {
    const r = await login('marta@correo.com', 'Marta2026Seg', { ip: ipNueva() });
    expect(r.status).toBe(200);
    expect(r.body.siguiente).toBe('/verificar-celular');
    expect(r.body.celular).toBe('+57 300 123 4576');
    const c = await put('/celular', { celular: '+57 300 123 4567' }, { token: r.body.token });
    expect(c.status).toBe(200);
    const e = await get('/celular', { token: r.body.token });
    expect(e.body.celular).toBe('+57 300 123 4567');
    expect((await sql(`SELECT celular_e164 FROM usuario WHERE correo = 'marta@correo.com'`))[0].celular_e164).toBe('+573001234567');
  });

  it('TC-1.2-12 Medir la equivalencia del 4.º intento y normalizar el correo del contador @P1', async () => {
    // 20 cuentas existentes distintas (una por envío)
    for (let i = 0; i < 20; i++) {
      await post('/registro', registroValido({ documento: String(60000000 + i), correo: `existe${i}@correo.com` }), { ip: ipNueva() });
    }
    await sql(`UPDATE usuario SET correo_verificado = true WHERE correo LIKE 'existe%'`);
    const ex: number[] = [];
    const no: number[] = [];
    for (let i = 0; i < 20; i++) {
      for (const correo of [`existe${i}@correo.com`, `noexiste${i}@correo.com`]) {
        for (let k = 0; k < 3; k++) await fallar(correo);
        const r = await login(correo, ERRADA, { ip: ipNueva() });
        expect(r.status).toBe(400);
        expect(r.body.mensaje).toBe(msg('MSG-03'));
        (correo.startsWith('existe') ? ex : no).push(tiempoServidor(r));
      }
    }
    expect(Math.abs(p95(ex) - p95(no))).toBeLessThanOrEqual(100);

    for (const c of ['ana@correo.com', 'ANA@correo.com', '  ana@correo.com  ']) await fallar(c);
    expect(await contador('ana@correo.com')).toBe(3);
    const cuarto = await login('ana@correo.com', ERRADA, { ip: ipNueva() });
    expect(cuarto.status).toBe(400);
    expect(cuarto.body.mensaje).toBe(msg('MSG-03'));
  });
});
