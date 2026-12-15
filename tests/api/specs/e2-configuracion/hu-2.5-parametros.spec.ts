import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { T, msg } from '@medireserva/mensajes';
import { auditoria, cerrarBd, fijarReloj, get, mensajesCanal, pacientesDePrueba, post, put, reiniciar, sesion, sql } from '../../soporte/cliente';

let laura: string;
const version = async () => (await get('/parametros', { token: laura })).body.version as number;
const guardar = async (cambios: Record<string, number>, tk = laura) => put('/parametros', { version: (await get('/parametros', { token: tk })).body.version, cambios }, { token: tk });
const valor = async (k: string) => (await get('/parametros', { token: laura })).body.valores[k];

describe('HU-2.5 Parámetros del sistema @inc1', () => {
  beforeEach(async () => {
    await reiniciar();
    laura = await sesion('laura@clinica.com');
  });
  afterAll(cerrarBd);

  it('TC-2.5-01 Rechazar y auditar un cambio que rompe V-01 y V-05 @P1', async () => {
    expect(await version()).toBe(12);
    const r = await guardar({ 'PAR-04': 0, 'PAR-01': 20 });
    expect(r.status).toBe(400);
    expect(r.body.mensaje).toBe('Incumple V-01 y V-05: PAR-04 debe ser al menos 55 min 10 s. No se guardó');
    expect(await version()).toBe(12);
    const [ev] = await auditoria(`accion = 'Cambio de parámetros' AND resultado = 'Rechazado'`);
    expect(ev.despues).toMatchObject({ 'PAR-04': 0, 'PAR-01': 20 });
    expect(JSON.stringify(ev.detalle)).toContain('V-01');
    expect(JSON.stringify(ev.detalle)).toContain('V-05');
  });

  it('TC-2.5-02 Aceptar PAR-01 = 20 min con PAR-04 = 1 h @P1', async () => {
    const r = await guardar({ 'PAR-01': 20 });
    expect(r.status).toBe(200);
    expect(r.body.mensaje).toBe(T.parametrosGuardados);
    expect(r.body.version).toBe(13);
  });

  it('TC-2.5-03 Validar V-05 en el borde de 45 min 10 s @P1', async () => {
    const a = await guardar({ 'PAR-04': 45 });
    expect(a.status).toBe(400);
    expect(a.body.mensaje).toBe('Incumple V-05: PAR-04 debe ser al menos 45 min 10 s. No se guardó');
    const b = await guardar({ 'PAR-04': 46 });
    expect(b.status).toBe(200);
  });

  it('TC-2.5-04 Aceptar el peor caso de V-05 con PAR-07 = 30 s y PAR-01 = 5 min @P1', async () => {
    const r = await guardar({ 'PAR-07': 30, 'PAR-01': 5 });
    expect(r.status).toBe(200);
    expect(r.body.mensaje).toBe(T.parametrosGuardados);
  });

  it('TC-2.5-05 Rechazar PAR-15 menor que PAR-10 (V-02) @P1', async () => {
    const r = await guardar({ 'PAR-15': 12 });
    expect(r.status).toBe(400);
    expect(r.body.mensaje).toBe('PAR-15 debe ser mayor o igual que PAR-10 (24 h). No se guardó');
  });

  it('TC-2.5-06 Validar el rango de PAR-01 en sus bordes @P1', async () => {
    for (const v of [4, 21]) {
      const r = await guardar({ 'PAR-01': v });
      expect(r.status, String(v)).toBe(400);
      expect(r.body.mensaje).toBe('El valor debe estar entre 5 y 20 minutos');
    }
    for (const v of [5, 20]) expect((await guardar({ 'PAR-01': v })).status, String(v)).toBe(200);
  });

  it('TC-2.5-07 Rechazar la alerta de PAR-22 antes del CAPTCHA (V-06) @P1', async () => {
    const a = await guardar({ 'PAR-22c': 2 });
    expect(a.status).toBe(400);
    expect(a.body.mensaje).toMatch(/^Incumple V-06/);
    expect((await guardar({ 'PAR-22c': 3 })).status).toBe(200);
  });

  it('TC-2.5-08 Guardar de forma atómica un conjunto válido y rechazar uno con un valor inválido @P1', async () => {
    const a = await guardar({ 'PAR-10': 48 });
    expect(a.status).toBe(400);
    expect(a.body.mensaje).toMatch(/PAR-15 debe ser mayor o igual que PAR-10/);
    const b = await guardar({ 'PAR-10': 48, 'PAR-15': 48 });
    expect(b.status).toBe(200);
    const fila = await sql(`SELECT valores->>'PAR-10' p10, valores->>'PAR-15' p15, creado_en FROM parametro_conjunto WHERE version = $1`, [b.body.version]);
    expect(fila[0]).toMatchObject({ p10: '48', p15: '48' });
    const c = await guardar({ 'PAR-10': 72, 'PAR-01': 30 });
    expect(c.status).toBe(400);
    expect(c.body.mensaje).toBe('El valor de PAR-01 debe estar entre 5 y 20 minutos. No se guardó ningún cambio');
    expect(await valor('PAR-10')).toBe(48);
  });

  it('TC-2.5-09 Rechazar el guardado sobre una versión vieja (parte API) @P1', async () => {
    const v = await version();
    const a = await put('/parametros', { version: v, cambios: { 'PAR-15': 48 } }, { token: laura });
    expect(a.body.version).toBe(v + 1);
    const b = await put('/parametros', { version: v, cambios: { 'PAR-10': 48 } }, { token: laura });
    expect(b.status).toBe(409);
    expect(b.body.mensaje).toBe(T.parametrosCambiaron);
    expect(await valor('PAR-10')).toBe(24);
  });

  it('TC-2.5-11 Responder 403 a un Administrador de sede que edita parámetros @P1', async () => {
    const adm = await sesion('adm.norte@clinica.com');
    const r = await put('/parametros', { version: 12, cambios: { 'PAR-10': 48 } }, { token: adm });
    expect(r.status).toBe(403);
    expect(await auditoria(`accion LIKE '%parámetros%' AND resultado = 'Denegado'`)).toHaveLength(1);
    expect(await valor('PAR-10')).toBe(24);
  });

  it('TC-2.5-18 Admitir solo frecuencias de 4, 6, 8 o 12 h para las consultas intermedias @P1', async () => {
    for (const f of [5, 3]) {
      const r = await guardar({ 'PAR-08c': f });
      expect(r.status).toBe(400);
      expect(r.body.mensaje).toBe(msg('MSG-29'));
    }
    expect(await version()).toBe(12);
    const ok = await guardar({ 'PAR-08c': 8 });
    expect(ok.status).toBe(200);
    expect(ok.body.corridasIntermedias).toEqual(['02:00', '10:00', '18:00']);
  });

  it('TC-2.5-21 Conservar la vigencia de un código de verificación ya emitido @P1 @reloj', async () => {
    await fijarReloj('2026-12-15T10:00:00');
    const marta = await sesion('marta@correo.com');
    expect((await post('/celular/codigo', {}, { token: marta })).body.enviado).toBe(true);
    const codigoMarta = (await mensajesCanal('sms', '+573001234576')).at(-1)!.codigo!;
    await fijarReloj('2026-12-15T10:01:00');
    expect((await guardar({ 'PAR-27vigencia': 5 })).status).toBe(200);
    await fijarReloj('2026-12-15T10:02:00');
    const [sofia] = await pacientesDePrueba('sofia', ['+573001112233']);
    expect((await post('/celular/codigo', {}, { token: sofia })).body.enviado).toBe(true);
    const codigoSofia = (await mensajesCanal('sms', '+573001112233')).at(-1)!.codigo!;
    await fijarReloj('2026-12-15T10:07:00');
    const s = await post('/celular/verificar', { codigo: codigoSofia }, { token: sofia });
    expect(s.status).toBe(400);
    expect(s.body.mensaje).toBe(T.codigoVencido);
    await fijarReloj('2026-12-15T10:09:59');
    const marta2 = await sesion('marta@correo.com');
    const m = await post('/celular/verificar', { codigo: codigoMarta }, { token: marta2 });
    expect(m.status).toBe(200);
    expect((await sql(`SELECT estado_celular FROM usuario WHERE correo = 'marta@correo.com'`))[0].estado_celular).toBe('verificado');
  });
});
