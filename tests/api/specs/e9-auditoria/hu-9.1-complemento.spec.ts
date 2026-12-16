/**
 * TC-9.1-06 (automatización V7): la auditoría no guarda secretos tras 50 cambios de contraseña y 100 pagos.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { T } from '@medireserva/mensajes';
import { CLAVES, cerrarBd, correosPara, crearTurnos, fijarReloj, horas, ipNueva, pacientesDePrueba, pagar, post, reiniciar, retener, sql, tokenDe } from '../../soporte/cliente';

/** Secuencias de 13 a 19 dígitos que pasan la verificación de Luhn (posibles PAN). */
function pansLuhn(texto: string): string[] {
  return (texto.match(/\d{13,19}/g) ?? []).filter((d) => {
    let s = 0;
    [...d].reverse().forEach((ch, i) => {
      let n = +ch;
      if (i % 2) n = n * 2 > 9 ? n * 2 - 9 : n * 2;
      s += n;
    });
    return s % 10 === 0;
  });
}

describe('HU-9.1 Auditoría sin secretos (V7) @inc1', () => {
  afterAll(cerrarBd);

  it('TC-9.1-06 Sin contraseñas, hashes Argon2/bcrypt, PAN ni CVV en la auditoría (50 cambios de clave y 100 pagos) @P3 @seguridad', async () => {
    await reiniciar();
    await fijarReloj('2026-12-15T10:00:00');
    const tks = await pacientesDePrueba('aud', Array.from({ length: 50 }, (_, i) => `+5730066600${String(i).padStart(2, '0')}`));
    // 100 pagos: cada paciente paga 2 citas en días distintos; el cliente envía además el PAN y el CVV en claro
    const dias = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-28'];
    const turnos = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', dias.flatMap((d) => horas(d, '08:00', '14:40')));
    expect(turnos).toHaveLength(100);
    const PANS = ['4111111111111111', '4242424242424242', '5555555555554444'];
    for (let k = 0; k < 100; k++) {
      const tk = tks[k % 50];
      const r = await retener(tk, turnos[k]);
      expect(r.status, `retener ${k}`).toBe(201);
      const pan = PANS[k % 3];
      const p = await pagar(tk, r.body.id, pan, undefined, { numero: pan, cvv: '737', titular: 'PRUEBA VOLUMEN' });
      expect(p.body.estado, `pago ${k}`).toBe('Aprobado');
    }
    expect((await sql(`SELECT count(*)::int n FROM auditoria WHERE accion = 'Pago aprobado'`))[0].n).toBe(100);

    const claves: string[] = [];
    // 50 cambios de contraseña por recuperación
    for (let i = 1; i <= 50; i++) {
      const correo = `aud${i}@correo.com`;
      expect((await post('/recuperacion', { correo }, { ip: ipNueva() })).status).toBe(200);
      const m = (await correosPara(correo, 3)).find((x) => x.Subject === T.asuntoRecuperacion)!;
      const clave = `Secreta${i}Auditoria2026`;
      claves.push(clave);
      expect((await post(`/recuperacion/${tokenDe(m.Text, '/restablecer?token')}`, { clave }, { ip: ipNueva() })).status, correo).toBe(200);
    }
    expect((await sql(`SELECT count(*)::int n FROM auditoria WHERE accion = 'Restablecimiento de contraseña'`))[0].n).toBe(50);

    const filas = await sql(`SELECT * FROM auditoria`);
    const texto = JSON.stringify(filas);
    for (const c of [...claves, ...Object.values(CLAVES)]) expect(texto.includes(c), c).toBe(false);
    expect(texto).not.toMatch(/\$argon2(id|i|d)\$/);
    expect(texto).not.toMatch(/\$2[aby]\$\d{2}\$/);
    expect(pansLuhn(texto)).toEqual([]);
    expect(texto).not.toMatch(/"(cvv|cvc|cvv2|codigo_seguridad)"/i);
    expect(texto).not.toMatch(/\b737\b/);
  }, 300_000);
});
