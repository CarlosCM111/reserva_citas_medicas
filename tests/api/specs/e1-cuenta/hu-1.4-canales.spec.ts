import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { T } from '@medireserva/mensajes';
import { cerrarBd, get, mensajesCanal, post, put, reiniciar, sesion, sql } from '../../soporte/cliente';

describe('HU-1.4 Consentimiento y canales @inc1', () => {
  beforeEach(reiniciar);
  afterAll(cerrarBd);

  it('TC-1.4-03 Impedir desactivar el correo transaccional por UI y por API (parte API) @P3 @manual-api', async () => {
    const ana = await sesion('ana@correo.com');
    const r = await put('/preferencias', { correo: false }, { token: ana });
    expect(r.status).toBe(400);
    expect(r.body.mensaje).toBe(T.correoNecesario);
    const p = await get('/preferencias', { token: ana });
    expect(p.body).toMatchObject({ correo: true, correoEditable: false, correoNota: T.correoNecesario });
  });

  it('TC-1.4-04 Pedir verificación al activar WhatsApp con celular sin verificar @P3 @manual-api', async () => {
    const rosa = await sesion('rosa@correo.com');
    const r = await put('/preferencias', { whatsapp: true }, { token: rosa });
    expect(r.status).toBe(400);
    expect(r.body.mensaje).toBe(T.verificaCelularWhatsapp);
    expect((await post('/celular/codigo', {}, { token: rosa })).body.enviado).toBe(true);
    const codigo = (await mensajesCanal('sms', '+573105550001')).at(-1)!.codigo!;
    expect((await post('/celular/verificar', { codigo: codigo === '000000' ? '000001' : '000000' }, { token: rosa })).status).toBe(400);
    expect((await get('/preferencias', { token: rosa })).body.whatsapp).toBe(false);
    expect((await post('/celular/verificar', { codigo }, { token: rosa })).status).toBe(200);
    const ok = await put('/preferencias', { whatsapp: true }, { token: rosa });
    expect(ok.status).toBe(200);
    expect(ok.body.whatsapp).toBe(true);
  });

  it('TC-1.4-05 Rechazar WhatsApp sobre un número activo en otra cuenta @P3 @manual-api', async () => {
    await sql(`UPDATE usuario SET celular_e164 = '+573001234567', whatsapp_activo = true WHERE correo = 'luis@correo.com'`);
    const ana = await sesion('ana@correo.com');
    const r = await put('/preferencias', { whatsapp: true }, { token: ana });
    expect(r.status).toBe(409);
    expect(r.body.mensaje).toBe(T.numeroEnOtraCuenta);
    expect((await sql(`SELECT whatsapp_activo FROM usuario WHERE correo = 'ana@correo.com'`))[0].whatsapp_activo).toBe(false);
  });

  it('TC-1.4-06 Rechazar WhatsApp sobre el mismo número escrito en otro formato @P3 @manual-api', async () => {
    await sql(`UPDATE usuario SET celular_e164 = '+573001234567', whatsapp_activo = true WHERE correo = 'luis@correo.com'`);
    // Ana verifica su celular escrito como "300-123-4567"
    await sql(`UPDATE usuario SET estado_celular = 'pendiente', celular_e164 = '+573009999999' WHERE correo = 'ana@correo.com'`);
    const ana = await sesion('ana@correo.com');
    expect((await post('/celular/codigo', { celular: '300-123-4567' }, { token: ana })).body.enviado).toBe(true);
    const codigo = (await mensajesCanal('sms', '+573001234567')).at(-1)!.codigo!;
    expect((await post('/celular/verificar', { codigo }, { token: ana })).status).toBe(200);
    const r = await put('/preferencias', { whatsapp: true }, { token: ana });
    expect(r.status).toBe(409);
    expect(r.body.mensaje).toBe(T.numeroEnOtraCuenta);
    expect((await sql(`SELECT celular_e164, whatsapp_activo FROM usuario WHERE correo = 'ana@correo.com'`))[0]).toEqual({ celular_e164: '+573001234567', whatsapp_activo: false });
  });
});
