import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { T } from '@medireserva/mensajes';
import { cambiarParametros, cerrarBd, citaPagada, crearTurnos, fijarReloj, mensajesCanal, modoCanal, post, reiniciar, sesion, sql } from '../../soporte/cliente';

const cola = async (citaId: string, canal = 'correo') =>
  (
    await sql(
      `SELECT plantilla, to_char(programada_para AT TIME ZONE 'America/Bogota', 'DD/MM HH24:MI') AS h, resultado,
              to_char(enviada_en AT TIME ZONE 'America/Bogota', 'DD/MM HH24:MI:SS') AS enviada
       FROM notificacion WHERE cita_id = $1 AND canal = $2 AND plantilla LIKE 'recordatorio%' ORDER BY programada_para`,
      [citaId, canal],
    )
  );

describe('HU-8.2 Recordatorios y HU-8.3 Notificaciones @inc3', () => {
  let ana: string;
  /** Mueve el reloj simulado y renueva la sesión de Ana (la inactividad de 30 min la vence). */
  const reloj = async (h: string) => {
    await fijarReloj(h);
    ana = await sesion('ana@correo.com');
  };
  beforeEach(async () => {
    await reiniciar();
    await reloj('2026-12-15T10:00:00');
    ana = await sesion('ana@correo.com');
  });
  afterAll(cerrarBd);

  it('TC-8.2-01 Recordatorios de 24 h y 2 h, enviados entre 0 y +5 min y nunca antes @P3', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const c = await citaPagada(ana, t);
    expect((await cola(c.citaId)).map((x) => `${x.plantilla} ${x.h}`)).toEqual(['recordatorio_24h 17/12 09:00', 'recordatorio_2h 18/12 07:00']);
    await reloj('2026-12-17T08:59:59');
    expect((await cola(c.citaId))[0].resultado).toBeNull();
    await reloj('2026-12-17T09:00:30');
    expect((await cola(c.citaId))[0]).toMatchObject({ resultado: 'enviado', enviada: '17/12 09:00:00' });
    await reloj('2026-12-18T07:01:00');
    expect((await cola(c.citaId))[1].resultado).toBe('enviado');
  });

  it('TC-8.2-02 Solo los recordatorios futuros: 15:00 solo el de 13:00; 12:00 y 11:30 ninguno @P3', async () => {
    const [a, b, d] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-15T15:00', '2026-12-15T12:00', '2026-12-15T11:30']);
    await sql(`UPDATE parametro_conjunto SET valores = jsonb_set(jsonb_set(valores, '{PAR-04}', '0'), '{PAR-05b}', '3')`);
    const x = await citaPagada(ana, a);
    expect((await cola(x.citaId)).map((r) => r.h)).toEqual(['15/12 13:00']);
    const y = await citaPagada(ana, b);
    expect(await cola(y.citaId)).toEqual([]);
    const z = await citaPagada(ana, d);
    expect(await cola(z.citaId)).toEqual([]);
  });

  it('TC-8.2-03 Cita cancelada a las 06:59:30: el recordatorio de 07:00 se descarta @P3', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const c = await citaPagada(ana, t);
    await reloj('2026-12-18T06:59:30');
    await post(`/citas/${c.citaId}/cancelar`, {}, { token: ana });
    await reloj('2026-12-18T07:05:00');
    const r = (await cola(c.citaId)).find((x) => x.plantilla === 'recordatorio_2h')!;
    expect(r.resultado).toBe(T.descartadoCancelada);
    expect(r.enviada).toBeNull();
  });

  it('TC-8.2-05 Reprogramar anula los anteriores y programa 20/12 11:00 y 21/12 09:00 @P3', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const [n] = await crearTurnos('Peña', 'Sede Norte', 'Dermatología', ['2026-12-21T11:00']);
    const c = await citaPagada(ana, t);
    const r = await post(`/citas/${c.citaId}/reprogramacion/retener`, { turnoId: n }, { token: ana });
    await post(`/citas/${c.citaId}/reprogramacion/confirmar`, { retencionId: r.body.id }, { token: ana });
    const vivos = (await cola(c.citaId)).filter((x) => !x.resultado).map((x) => x.h);
    expect(vivos).toEqual(['20/12 11:00', '21/12 09:00']);
  });

  it('TC-8.2-06/07/08 Mantenimiento del domingo: 05:00 se envía a las 04:00; 04:00 se descarta; 06:30 a las 04:30 @P3', async () => {
    const [a, b, d] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-20T05:00', '2026-12-20T04:00', '2026-12-20T06:30']);
    await sql(`UPDATE parametro_conjunto SET valores = jsonb_set(valores, '{PAR-05b}', '3')`);
    const x = await citaPagada(ana, a);
    const y = await citaPagada(ana, b);
    const z = await citaPagada(ana, d);
    const dos = async (id: string) => (await cola(id)).find((r) => r.plantilla === 'recordatorio_2h')!;
    expect((await dos(x.citaId)).h).toBe('20/12 04:00');
    expect((await dos(y.citaId)).resultado).toBe(T.descartadoInicio);
    expect((await dos(z.citaId)).h).toBe('20/12 04:30');
    await reloj('2026-12-20T04:01:00');
    expect((await dos(x.citaId)).resultado).toBe('enviado');
    expect((await dos(z.citaId)).resultado).toBeNull();
    await reloj('2026-12-20T04:31:00');
    expect((await dos(z.citaId)).resultado).toBe('enviado');
  });

  it('TC-8.2-09 PAR-16 se congela en la cita al confirmar @P3', async () => {
    const [t, u] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00', '2026-12-18T10:00']);
    const c = await citaPagada(ana, t);
    await cambiarParametros({ 'PAR-16': [24] });
    const luis = await sesion('luis@correo.com');
    const l = await citaPagada(luis, u);
    expect(await cola(c.citaId)).toHaveLength(2);
    expect((await cola(l.citaId)).map((x) => x.plantilla)).toEqual(['recordatorio_24h']);
    await cambiarParametros({ 'PAR-16': [24, 2] });
  });

  it('TC-8.2-10 Al reprogramar se usa el PAR-16 vigente: solo el de 20/12 09:00 @P3', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const [n] = await crearTurnos('Peña', 'Sede Norte', 'Dermatología', ['2026-12-21T09:00']);
    const c = await citaPagada(ana, t);
    await cambiarParametros({ 'PAR-16': [24] });
    const r = await post(`/citas/${c.citaId}/reprogramacion/retener`, { turnoId: n }, { token: ana });
    await post(`/citas/${c.citaId}/reprogramacion/confirmar`, { retencionId: r.body.id }, { token: ana });
    expect((await cola(c.citaId)).filter((x) => !x.resultado).map((x) => x.h)).toEqual(['20/12 09:00']);
    await cambiarParametros({ 'PAR-16': [24, 2] });
  });

  it('TC-8.3-01 WhatsApp con error: correo al primer intento y WhatsApp a T0, +1, +5 y +15 min @P2', async () => {
    await sql(`UPDATE usuario SET whatsapp_activo = true WHERE correo = 'ana@correo.com'`);
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const c = await citaPagada(ana, t);
    await modoCanal('whatsapp', 'caida');
    await reloj('2026-12-15T10:10:00');
    await post(`/citas/${c.citaId}/cancelar`, {}, { token: ana });
    for (const h of ['10:10:01', '10:11:00', '10:15:00', '10:25:00']) await reloj(`2026-12-15T${h}`);
    const n = await sql(`SELECT canal, resultado, intentos, envios FROM notificacion WHERE plantilla = 'cancelacion' ORDER BY canal`);
    expect(n[0]).toMatchObject({ canal: 'correo', resultado: 'enviado', intentos: 1 });
    expect(n[1]).toMatchObject({ canal: 'whatsapp', resultado: 'fallido', intentos: 4 });
    expect(n[1].envios.map((e: any) => e.en.slice(11, 16))).toEqual(['15:10', '15:11', '15:15', '15:25']);
    expect(n[1].envios.every((e: any) => e.plantilla === 'cancelacion' && e.canal === 'whatsapp' && e.resultado === 'fallido')).toBe(true);
    expect((await mensajesCanal('whatsapp')).filter((m) => m.resultado === 'caida').length).toBeGreaterThanOrEqual(4);
  });
});
