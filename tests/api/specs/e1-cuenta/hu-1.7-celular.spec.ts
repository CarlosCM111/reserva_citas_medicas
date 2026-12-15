import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { T } from '@medireserva/mensajes';
import { avanzar, cerrarBd, correosPara, fijarReloj, get, ipNueva, mensajesCanal, modoCanal, pacientesDePrueba, post, reiniciar, sql } from '../../soporte/cliente';

const CEL = '+573001234567';
const pedir = (token: string, b: Record<string, unknown> = {}) => post('/celular/codigo', b, { token, ip: ipNueva() });
const ultimoCodigo = async (canal: 'sms' | 'voz' = 'sms', numero = CEL) => (await mensajesCanal(canal, numero)).filter((m) => m.resultado === 'enviado').at(-1)!.codigo!;
const sembrarEnvios = (numero: string, dia: string, canales: string[], hora = 10) =>
  sql(
    `INSERT INTO envio_codigo (numero, canal, dia_sede, hora_sede, enviado_en) SELECT $1, c, $2::date, $4, $2::date + make_interval(hours => $4) FROM unnest($3::text[]) c`,
    [numero, dia, canales, hora],
  );

describe('HU-1.7 Verificar el celular @inc1', () => {
  beforeEach(reiniciar);
  afterAll(cerrarBd);

  it('TC-1.7-03 Invalidar el código tras 3 intentos errados @P1', async () => {
    const [tk] = await pacientesDePrueba('c3', [CEL]);
    expect((await pedir(tk)).body.enviado).toBe(true);
    const bueno = await ultimoCodigo();
    const r1 = await post('/celular/verificar', { codigo: '111111' }, { token: tk });
    const r2 = await post('/celular/verificar', { codigo: '222222' }, { token: tk });
    expect([r1.status, r2.status]).toEqual([400, 400]);
    const r3 = await post('/celular/verificar', { codigo: '333333' }, { token: tk });
    expect(r3.body.mensaje).toBe(T.codigoInvalido);
    const r4 = await post('/celular/verificar', { codigo: bueno }, { token: tk });
    expect(r4.status).toBe(400);
    expect(r4.body.mensaje).toBe(T.codigoInvalido);
  });

  it('TC-1.7-04 Respetar la espera de 60 s para reenviar e invalidar el anterior @P1 @reloj', async () => {
    await fijarReloj('2026-12-15T10:00:00');
    const [tk] = await pacientesDePrueba('c4', [CEL]);
    await pedir(tk);
    const c1 = await ultimoCodigo();
    await fijarReloj('2026-12-15T10:00:30');
    const r = await pedir(tk);
    expect(r.status).toBe(429);
    expect(r.body.mensaje).toBe(T.esperaReenvio(30));
    await fijarReloj('2026-12-15T10:01:00');
    expect((await pedir(tk)).body.enviado).toBe(true);
    const c2 = await ultimoCodigo();
    expect((await mensajesCanal('sms', CEL)).length).toBe(2);
    if (c1 !== c2) {
      const v = await post('/celular/verificar', { codigo: c1 }, { token: tk });
      expect(v.status).toBe(400);
    }
  });

  it('TC-1.7-06 Limitar a 5 códigos por número al día sumando SMS y llamada @P1', async () => {
    await sembrarEnvios(CEL, '2026-12-15', ['sms', 'sms', 'sms', 'voz'], 8);
    const [tk] = await pacientesDePrueba('c6', [CEL]);
    const quinto = await pedir(tk);
    expect(quinto.body.enviado).toBe(true);
    expect(quinto.body.codigosHoy).toBe(5);
    await avanzar(60);
    const sexto = await pedir(tk);
    expect(sexto.status).toBe(429);
    expect(sexto.body.mensaje).toBe(T.maximoCodigos);
    expect((await mensajesCanal('sms', CEL)).length).toBe(1);
  });

  it('TC-1.7-07 Rechazar números extranjeros y móviles incompletos @P1', async () => {
    const [tk] = await pacientesDePrueba('c7', [CEL]);
    for (const celular of ['+1 900 555 0100', '+44 20 7946 0000', '+57 300 12 34']) {
      const r = await pedir(tk, { celular });
      expect(r.status, celular).toBe(400);
      expect(r.body.mensaje).toBe(T.celularInvalido);
    }
    expect(await mensajesCanal('sms')).toHaveLength(0);
  });

  it('TC-1.7-10 Ofrecer la llamada cuando solo el SMS está caído @P1', async () => {
    const [tk] = await pacientesDePrueba('c10', [CEL]);
    await modoCanal('sms', 'timeout');
    const t0 = Date.now();
    const r = await pedir(tk);
    const espera = Date.now() - t0;
    expect(espera).toBeGreaterThanOrEqual(9_500);
    expect(r.body.enviado).toBe(false);
    expect(r.body.ofrecerLlamada).toBe(true);
    expect(r.body.mensaje).toBe(T.codigoPorLlamada);
    const v = await pedir(tk, { canal: 'voz' });
    expect(v.body.enviado).toBe(true);
    expect((await mensajesCanal('voz', CEL)).filter((m) => m.resultado === 'enviado')).toHaveLength(1);
  });

  it('TC-1.7-11 Alertar el bombeo de SMS y respetar límites por número @P1 @reloj', async () => {
    await fijarReloj('2026-12-15T14:00:00');
    await post('/qa/historial-codigos', { hora: 14, promedio: 40 });
    const numeros: string[] = [];
    for (let i = 0; i < 1000; i++) numeros.push(`+5731${String(10000000 + i).slice(-8)}`);
    for (let i = 0; i < 50; i++) numeros[100 + i * 10] = `+1900555${String(1000 + i)}`; // 50 extranjeros
    const repetido = '+573209998877';
    for (let i = 0; i < 8; i++) numeros[5 + i * 100] = repetido;
    const tokens = await pacientesDePrueba('bomb', numeros.map((n) => (n.startsWith('+57') ? n : CEL)));
    const alertaEn: number[] = [];
    for (let i = 0; i < 1000; i++) {
      const r = await post('/celular/codigo', { celular: numeros[i] }, { token: tokens[i], ip: `186.80.${i % 100}.9` });
      if (!numeros[i].startsWith('+57')) expect(r.status).toBe(400);
      if (alertaEn.length === 0 && (await sql(`SELECT 1 FROM alerta WHERE tipo = 'bombeo_sms'`)).length) {
        alertaEn.push((await sql(`SELECT count(*)::int n FROM envio_codigo WHERE dia_sede = '2026-12-15' AND hora_sede = 14`))[0].n);
      }
    }
    expect(alertaEn).toEqual([121]);
    const correos = await correosPara('laura@clinica.com');
    expect(correos.some((c) => c.Subject.startsWith('Alerta: volumen anormal'))).toBe(true);
    expect((await mensajesCanal('sms', repetido)).filter((m) => m.resultado === 'enviado')).toHaveLength(5);
    const sms = await mensajesCanal('sms');
    expect(sms.filter((m) => !m.numero.startsWith('+57'))).toHaveLength(0);
  });

  it('TC-1.7-13 Rechazar los formatos no admitidos del celular @P1', async () => {
    const [tk] = await pacientesDePrueba('c13', [CEL]);
    for (const celular of ['0057 300 123 4567', '300 123 456', '300 123 45678', '300 123 456A']) {
      const r = await pedir(tk, { celular });
      expect(r.status, celular).toBe(400);
      expect(r.body.mensaje).toBe(T.celularInvalido);
    }
    expect(await mensajesCanal('sms')).toHaveLength(0);
  });

  it('TC-1.7-14 Contar el límite diario sobre el número normalizado @P1', async () => {
    await sembrarEnvios(CEL, '2026-12-15', ['sms', 'sms', 'sms', 'voz', 'voz'], 8);
    const tks = await pacientesDePrueba('c14', [CEL, CEL]);
    const a = await pedir(tks[0], { celular: '300-123-4567' });
    const b = await pedir(tks[1], { celular: '+573001234567' });
    for (const r of [a, b]) {
      expect(r.status).toBe(429);
      expect(r.body.mensaje).toBe(T.maximoCodigos);
    }
    expect(await mensajesCanal('sms')).toHaveLength(0);
  });

  it('TC-1.7-15 Reiniciar el límite diario de códigos a las 00:00 de la sede @P1 @reloj', async () => {
    await sembrarEnvios(CEL, '2026-12-15', ['sms', 'sms', 'sms', 'voz', 'voz'], 20);
    await fijarReloj('2026-12-15T23:59:59');
    const [tk] = await pacientesDePrueba('c15', [CEL]);
    const a = await pedir(tk);
    expect(a.status).toBe(429);
    expect(a.body.mensaje).toBe(T.maximoCodigos);
    expect(await mensajesCanal('sms')).toHaveLength(0);
    await fijarReloj('2026-12-16T00:00:00');
    const b = await pedir(tk);
    expect(b.body.enviado).toBe(true);
    expect(b.body.codigosHoy).toBe(1);
    expect((await sql(`SELECT dia_sede::text d FROM envio_codigo WHERE numero = $1 ORDER BY enviado_en DESC LIMIT 1`, [CEL]))[0].d).toBe('2026-12-16');
  });

  it('TC-1.7-16 Rechazar celulares con "+" sin 57, dígitos no ASCII o 13 dígitos @P1', async () => {
    const [tk] = await pacientesDePrueba('c16', [CEL]);
    for (const celular of ['+3001234567', '++573001234567', '３００１２３４５６７', '5730012345678']) {
      const r = await pedir(tk, { celular });
      expect(r.status, celular).toBe(400);
      expect(r.body.mensaje).toBe(T.celularInvalido);
    }
    expect(await mensajesCanal('sms')).toHaveLength(0);
    expect((await get('/celular', { token: tk })).body.celularE164).toBe(CEL);
  });
});
