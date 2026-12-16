/**
 * Casos de HU-8.1 y HU-8.3 que la Fase 3 dejó manuales o sin prueba (automatización V7).
 * El fallo del servidor de correo se simula con el punto de fallo QA "correo" (POST /qa/fallo).
 */
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatoCOP, T } from '@medireserva/mensajes';
import {
  cerrarBd,
  citaEps,
  citaPagada,
  comprobantePdf,
  correosPara,
  crearTurnos,
  fijarConvenio,
  fijarReloj,
  get,
  marcaSimulada,
  mensajesCanal,
  modoCanal,
  pacientesDePrueba,
  pagar,
  pasarela,
  post,
  procesarTrabajos,
  reiniciar,
  retener,
  sesion,
  simEps,
  sql,
  textoPdf,
} from '../../soporte/cliente';

const falloCorreo = (activo: boolean) => post('/qa/fallo', { punto: 'correo', activo });
const txDe = async (pagoId: string) => (await pasarela.transacciones()).find((t) => t.referencia === `REF-${pagoId}`);
const CEL_ANA = async () => (await sql(`SELECT celular_e164 c FROM usuario WHERE correo = 'ana@correo.com'`))[0].c as string;
/** Luhn: detecta cualquier secuencia de 13 a 19 dígitos que sea un PAN válido. */
const pans = (texto: string) =>
  (texto.match(/\d[\d ]{11,22}\d/g) ?? [])
    .map((x) => x.replace(/ /g, ''))
    .filter((d) => d.length >= 13 && d.length <= 19)
    .filter((d) => [...d].reverse().reduce((s, ch, i) => s + (i % 2 ? ((+ch * 2) % 10) + Math.floor((+ch * 2) / 10) : +ch), 0) % 10 === 0);

describe('HU-8.1 Comprobante (V7) @inc3', () => {
  let ana: string;
  beforeEach(async () => {
    await reiniciar();
    await fijarReloj('2026-12-15T10:00:00');
    ana = await sesion('ana@correo.com');
  });
  afterEach(() => falloCorreo(false));
  afterAll(cerrarBd);

  it('TC-8.1-02 Contenido del PDF completo y sin datos sensibles (solo •••• 4242) @P3 @seguridad', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const x = await citaPagada(ana, t, '4242424242424242');
    const texto = await textoPdf(await comprobantePdf(ana, x.citaId));
    for (const campo of [
      `Código de la cita: ${x.codigo}`,
      'Paciente: Ana',
      'Médico: Dr. Andrés Núñez',
      'Especialidad: Dermatología',
      'Sede: Sede Norte',
      '18/12/2026, 09:00 (hora de Bogotá)',
      'Valor pagado: 85.000 COP',
      'Tarjeta: •••• 4242',
      'Política de cancelación: Cancelación gratuita hasta el 17/12/2026 a las 09:00',
    ])
      expect(texto, campo).toContain(campo);
    const [p] = await sql(`SELECT monto FROM pago WHERE id = $1`, [x.pagoId]);
    expect(p.monto).toBe(85000);
    expect(pans(texto)).toEqual([]);
    expect(texto).not.toMatch(/CVV|CVC|\b\d{3}\b(?=\s*$)|diagn[oó]stico/i);
  });

  it('TC-8.1-04 Sin consentimiento de WhatsApp solo se envía el correo @P3', async () => {
    await sql(`UPDATE usuario SET whatsapp_activo = false WHERE correo = 'ana@correo.com'`);
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const x = await citaPagada(ana, t);
    await procesarTrabajos();
    const n = await sql(`SELECT canal FROM notificacion WHERE cita_id = $1 AND plantilla = 'comprobante'`, [x.citaId]);
    expect(n.map((r) => r.canal)).toEqual(['correo']);
    expect(await mensajesCanal('whatsapp', await CEL_ANA())).toEqual([]);
    expect((await correosPara('ana@correo.com', 1)).some((m) => m.Subject === T.asuntoComprobante)).toBe(true);
  });

  it("TC-8.1-05 Nombre con tildes, ñ y apóstrofo idéntico en PDF y WhatsApp @P3", async () => {
    const nombre = "María José D'Alessandro Ñúñez";
    await sql(`UPDATE usuario SET nombres = 'María José', apellidos = 'D''Alessandro Ñúñez', whatsapp_activo = true WHERE correo = 'ana@correo.com'`);
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const x = await citaPagada(ana, t);
    await procesarTrabajos();
    const texto = await textoPdf(await comprobantePdf(ana, x.citaId));
    expect(texto).toContain(`Paciente: ${nombre}`);
    const wa = await mensajesCanal('whatsapp', await CEL_ANA());
    expect(wa).toHaveLength(1);
    expect(wa[0].texto).toContain(`hola ${nombre},`);
    for (const t2 of [texto, wa[0].texto]) expect(t2).not.toMatch(/\?{1}[a-z]|&#|&amp;|&apos;|Ã/);
    expect(Buffer.from(wa[0].texto, 'utf8').includes(Buffer.from(nombre, 'utf8'))).toBe(true);
  });

  it('TC-8.1-06 Si el correo responde 503 la cita sigue Confirmada y se reintenta a 1, 5 y 15 min @P3', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    await falloCorreo(true);
    const x = await citaPagada(ana, t);
    await procesarTrabajos();
    expect((await sql(`SELECT estado FROM cita WHERE id = $1`, [x.citaId]))[0].estado).toBe('Confirmada');
    const trabajo = async () =>
      (
        await sql(
          `SELECT estado, intentos, ultimo_error, to_char(ejecutar_en AT TIME ZONE 'America/Bogota', 'HH24:MI') h FROM trabajo
           WHERE tipo = 'correo.enviar' AND payload->>'asunto' = $1`,
          [T.asuntoComprobante],
        )
      )[0];
    expect(await trabajo()).toMatchObject({ estado: 'pendiente', intentos: 1, h: '10:01', ultimo_error: 'Servidor de correo respondió 503' });
    await fijarReloj('2026-12-15T10:01:00');
    expect(await trabajo()).toMatchObject({ intentos: 2, h: '10:05' });
    await fijarReloj('2026-12-15T10:05:00');
    expect(await trabajo()).toMatchObject({ intentos: 3, h: '10:15' });
    // El servidor vuelve antes del tercer reintento: el comprobante llega a las 10:15
    await falloCorreo(false);
    await fijarReloj('2026-12-15T10:15:00');
    expect(await trabajo()).toMatchObject({ estado: 'hecho', intentos: 4 });
    expect((await correosPara('ana@correo.com', 1)).filter((m) => m.Subject === T.asuntoComprobante)).toHaveLength(1);
    expect((await sql(`SELECT estado FROM cita WHERE id = $1`, [x.citaId]))[0].estado).toBe('Confirmada');
  });
});

describe('HU-8.3 Notificaciones de cambios (V7) @inc3', () => {
  let ana: string;
  let med: string;
  const reloj = async (h: string) => {
    await fijarReloj(h);
    ana = await sesion('ana@correo.com');
    med = await sesion('dr.nunez@clinica.com');
  };
  const bloquear = (fecha: string) => post('/bloqueos', { motivo: 'Incapacidad', fecha, confirmar: true }, { token: med });
  const llamadas = async () => (await get('/alertas?tipo=llamar_paciente', { token: await sesion('rec.norte@clinica.com') })).body.alertas.map((a: any) => a.texto as string);
  beforeEach(async () => {
    await reiniciar();
    await reloj('2026-12-15T10:00:00');
  });
  afterEach(async () => {
    await falloCorreo(false);
    await modoCanal('whatsapp', 'ok');
  });
  afterAll(cerrarBd);

  it('TC-8.3-02 Con todos los canales caídos en un cambio de la clínica, recepción ve "Contactar a Ana por teléfono" @P2', async () => {
    await sql(`UPDATE usuario SET whatsapp_activo = true WHERE correo = 'ana@correo.com'`);
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-23T09:00']);
    await citaPagada(ana, t);
    await procesarTrabajos();
    await falloCorreo(true);
    await modoCanal('whatsapp', 'caida');
    await reloj('2026-12-15T10:10:00');
    expect((await bloquear('2026-12-23')).status).toBe(200);
    const contactar = 'Contactar a Ana por teléfono: cita 23/12/2026 09:00 afectada';
    // S-74: toda cita afectada genera la alerta de llamada con el plazo; la de canales fallidos llega al agotar los reintentos
    for (const h of ['10:10:01', '10:11:00', '10:15:00']) await reloj(`2026-12-15T${h}`);
    const antes = await llamadas();
    expect(antes).toHaveLength(1);
    expect(antes[0]).toMatch(/^Llamar a Ana: cita 23\/12\/2026 09:00 afectada, responder antes del \d{2}\/12\/2026 a las \d{2}:\d{2}$/);
    await reloj('2026-12-15T10:25:00');
    expect(await llamadas()).toContain(contactar);
    const n = await sql(`SELECT canal, resultado, intentos FROM notificacion WHERE plantilla = 'cita_afectada' ORDER BY canal`);
    expect(n).toEqual([
      { canal: 'correo', resultado: 'fallido', intentos: 4 },
      { canal: 'whatsapp', resultado: 'fallido', intentos: 4 },
    ]);
  });

  it('TC-8.3-03 Si fallan todos los canales en un evento del paciente no hay alerta de llamada, pero sí métrica @P2', async () => {
    await sql(`UPDATE usuario SET whatsapp_activo = true WHERE correo = 'ana@correo.com'`);
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-23T09:00']);
    const x = await citaPagada(ana, t);
    await procesarTrabajos();
    await falloCorreo(true);
    await modoCanal('whatsapp', 'caida');
    await reloj('2026-12-15T10:10:00');
    expect((await post(`/citas/${x.citaId}/cancelar`, {}, { token: ana })).status).toBe(200);
    for (const h of ['10:10:01', '10:11:00', '10:15:00', '10:25:00']) await reloj(`2026-12-15T${h}`);
    const n = await sql(`SELECT canal, resultado FROM notificacion WHERE plantilla = 'cancelacion' ORDER BY canal`);
    expect(n.map((r) => r.resultado)).toEqual(['fallido', 'fallido']);
    expect(await llamadas()).toEqual([]);
    const m = await sql(`SELECT detalle FROM monitoreo WHERE tipo = 'notificacion_fallida'`);
    expect(m.map((r) => `${r.detalle.canal}:${r.detalle.plantilla}`).sort()).toEqual(['correo:cancelacion', 'whatsapp:cancelacion']);
  });

  it('TC-8.3-04 Bloqueo de una semana con 40 citas: 40 notificaciones y resumen "38 enviadas, 2 fallidas" @P2 @volumen', async () => {
    const dias = ['21', '22', '23', '24', '28'];
    const inicios = dias.flatMap((d) => ['08:00', '08:20', '08:40', '09:00', '09:20', '09:40', '10:00', '10:20'].map((h) => `2026-12-${d}T${h}`));
    const turnos = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', inicios);
    const tks = await pacientesDePrueba('masivo', turnos.map((_, i) => `+5730077700${String(i).padStart(2, '0')}`));
    for (const [i, t] of turnos.entries()) await citaPagada(tks[i], t);
    await procesarTrabajos();
    await sql(`UPDATE usuario SET correo = 'masivo-invalido-' || documento_canonico WHERE correo IN ('masivo1@correo.com', 'masivo2@correo.com')`);
    await reloj('2026-12-15T11:00:00');
    const b = await post('/bloqueos', { motivo: 'Congreso', inicio: '2026-12-21T00:00', fin: '2026-12-29T00:00', confirmar: true }, { token: med });
    expect(b.status).toBe(200);
    expect((await sql(`SELECT count(*)::int n FROM notificacion WHERE plantilla = 'cita_afectada'`))[0].n).toBe(40);
    for (const h of ['11:00:01', '11:01:00', '11:05:00', '11:15:00']) await reloj(`2026-12-15T${h}`);
    const laura = await sesion('laura@clinica.com');
    const [a] = (await get('/alertas?tipo=citas_afectadas', { token: laura })).body.alertas;
    expect(a.texto).toBe(T.alertaAdminAfectadas(40, 'bloqueo de agenda'));
    expect(a.resumen).toBe('38 enviadas, 2 fallidas');
    expect(a.fallidas.map((f: any) => f.paciente)).toEqual(['Prueba Volumen', 'Prueba Volumen']);
    expect(a.fallidas).toHaveLength(2);
  }, 120_000);

  it('TC-8.3-05 Cancelación inmediata por bloqueo: canales entregados y además alerta de llamada @P2', async () => {
    await sql(`UPDATE usuario SET whatsapp_activo = true WHERE correo = 'ana@correo.com'`);
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-16T09:00']);
    await citaPagada(ana, t);
    await reloj('2026-12-16T08:00:00');
    expect((await bloquear('2026-12-16')).status).toBe(200);
    await reloj('2026-12-16T08:00:30');
    const n = await sql(`SELECT canal, resultado FROM notificacion WHERE plantilla = 'cancelacion_clinica' ORDER BY canal`);
    expect(n).toEqual([
      { canal: 'correo', resultado: 'enviado' },
      { canal: 'whatsapp', resultado: 'enviado' },
    ]);
    expect(await llamadas()).toContain('Llamar a Ana: cita 16/12/2026 09:00 cancelada por la clínica');
  });

  it('TC-8.3-06 Reprogramación requerida nocturna: aviso inmediato y alerta "responder antes de las 07:00" @P2', async () => {
    await sql(`UPDATE usuario SET whatsapp_activo = true WHERE correo = 'ana@correo.com'`);
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-16T09:00']);
    await citaPagada(ana, t);
    await reloj('2026-12-15T17:00:00');
    expect((await bloquear('2026-12-16')).status).toBe(200);
    await reloj('2026-12-15T17:00:30');
    const n = await sql(`SELECT canal, resultado, to_char(enviada_en AT TIME ZONE 'America/Bogota', 'HH24:MI') h FROM notificacion WHERE plantilla = 'cita_afectada' ORDER BY canal`);
    expect(n).toEqual([
      { canal: 'correo', resultado: 'enviado', h: '17:00' },
      { canal: 'whatsapp', resultado: 'enviado', h: '17:00' },
    ]);
    expect(await llamadas()).toContain('Llamar a Ana: cita 16/12/2026 09:00 afectada, responder antes de las 07:00');
  });

  it('TC-8.3-07 Plantilla y destinatario de los eventos de AC-8.3-05 @P2', async () => {
    const asuntos = async (correo: string) => (await correosPara(correo)).map((m) => ({ asunto: m.Subject, texto: m.Text }));
    const tiene = async (correo: string, asunto: string, fragmento: string) =>
      expect((await asuntos(correo)).some((m) => m.asunto === asunto && m.texto.includes(fragmento)), `${asunto}: ${fragmento}`).toBe(true);

    // 1. Pago en verificación
    const [t1, t2] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00', '2026-12-21T09:00']);
    const r1 = (await retener(ana, t1)).body.id;
    await pasarela.control({ sinRespuesta: true });
    const p1 = await pagar(ana, r1);
    await pasarela.control({ sinRespuesta: false });
    expect(p1.body.estado).toBe('En verificación');
    await tiene('ana@correo.com', T.asuntoPagoVerificacion, '');
    // 4. Pago devuelto por éxito tardío (llega fuera de la ventana de 30 min)
    await sql(`UPDATE pago SET verificacion_desde = verificacion_desde - interval '40 min' WHERE id = $1`, [p1.body.id]);
    await pasarela.forzar((await txDe(p1.body.id)).id, { estado: 'APPROVED', webhook: true, marcaTiempo: await marcaSimulada() });
    await tiene('ana@correo.com', T.asuntoDevolucion, T.tardioFueraVentana(formatoCOP(85000)));
    // 2 y 3. Reembolso iniciado (fecha máxima) y completado
    const x = await citaPagada(ana, t2);
    await post(`/citas/${x.citaId}/cancelar`, {}, { token: ana });
    await tiene('ana@correo.com', T.asuntoDevolucion, 'a más tardar el');
    await tiene('ana@correo.com', T.asuntoDevolucion, T.devolvimos(formatoCOP(85000), '1111', 10));

    // 5. Intento de pago rechazado por un bloqueo: correo al paciente, sin cobro
    const luis = await sesion('luis@correo.com');
    const [t3] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-23T09:00']);
    const r3 = (await retener(luis, t3)).body.id;
    await bloquear('2026-12-23');
    const p3 = await pagar(luis, r3);
    expect(p3.body.mensaje ?? p3.body.error?.mensaje).toBe(T.horarioNoDisponibleSinCobro);
    await tiene('luis@correo.com', T.asuntoPagoNoRealizado, T.horarioNoDisponibleSinCobro);

    // 6. Cita cancelada por un bloqueo durante el pago (aprobación dentro del umbral de cancelación inmediata)
    await sql(`UPDATE parametro_conjunto SET valores = jsonb_set(valores, '{PAR-04}', '0')`);
    const [t4] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-16T09:00']);
    await reloj('2026-12-16T07:00:00');
    const r4 = (await retener(await sesion('marta@correo.com'), t4)).body.id;
    await pasarela.control({ pendiente: true });
    const p4 = await pagar(await sesion('marta@correo.com'), r4);
    await pasarela.control({ pendiente: false });
    expect(p4.body.estado).toBe('Pendiente');
    await bloquear('2026-12-16');
    await pasarela.forzar((await txDe(p4.body.id)).id, { estado: 'APPROVED', webhook: true, marcaTiempo: await marcaSimulada() });
    await tiene('marta@correo.com', T.asuntoCanceladaClinica, T.canceladaMientrasPagabas);

    // 10. Anulación de autorización EPS pendiente: solo al Administrador general (alerta sin sede)
    await reloj('2026-12-16T08:00:00');
    await fijarConvenio('EPS Andina', 'Dermatología', { valor: 17.5, autorizacion: true });
    const [t5] = await crearTurnos('Ortiz', 'Sede Norte', 'Dermatología', ['2026-12-28T09:00']);
    const e = await citaEps(ana, t5, 'AUT-2026-778899');
    await simEps.control({ modo: 'caida' });
    await post(`/citas/${e.citaId}/cancelar`, {}, { token: ana });
    for (const h of ['08:00:01', '08:01:00', '08:05:00', '08:15:00']) await reloj(`2026-12-16T${h}`);
    await simEps.control({ modo: 'activa' });
    const laura = await sesion('laura@clinica.com');
    const eps = (await get('/alertas?tipo=anulacion_eps', { token: laura })).body.alertas;
    expect(eps).toHaveLength(1);
    expect(eps[0].sedeId).toBeNull();
    expect((await get('/alertas?tipo=anulacion_eps', { token: await sesion('rec.norte@clinica.com') })).body.alertas).toEqual([]);
    expect((await asuntos('ana@correo.com')).some((m) => m.texto.includes('AUT-2026-778899'))).toBe(false);
    // 7 a 9 (suspensión, extensión y levantamiento) se verifican en TC-7.2-01, TC-7.2-07 y TC-7.2-05
  }, 120_000);
});

describe('HU-8.2 Recordatorios en volumen (V7) @inc3', () => {
  beforeEach(async () => {
    await reiniciar();
    await fijarReloj('2026-12-15T10:00:00');
  });
  afterAll(cerrarBd);

  it('TC-8.2-04 Ninguno de 200 recordatorios de las 07:00 sale antes de su hora; todos entre 07:00:00 y 07:05:00 @P3 @volumen', async () => {
    const ana = await sesion('ana@correo.com');
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const x = await citaPagada(ana, t);
    await procesarTrabajos();
    // 200 recordatorios de la misma cita programados a las 07:00 (como los programa la confirmación), cada uno con su trabajo
    await sql(
      `WITH n AS (
         INSERT INTO notificacion (id, cita_id, usuario_id, canal, plantilla, programada_para, destino, asunto, texto)
         SELECT gen_random_uuid(), $1, (SELECT id FROM usuario WHERE correo = 'ana@correo.com'), 'correo', 'recordatorio_2h_v' || i,
                '2026-12-18 07:00-05', 'ana@correo.com', $2, 'Te recordamos tu cita'
         FROM generate_series(1, 200) i RETURNING id)
       INSERT INTO trabajo (tipo, ejecutar_en, payload, clave_unica)
       SELECT 'notificacion.enviar', '2026-12-18 07:00-05', jsonb_build_object('id', n.id), 'notificacion.enviar:' || n.id || ':0' FROM n`,
      [x.citaId, T.asuntoRecordatorio],
    );
    const enviados = async () =>
      sql(`SELECT to_char(enviada_en AT TIME ZONE 'America/Bogota', 'HH24:MI:SS') h FROM notificacion WHERE plantilla LIKE 'recordatorio_2h_v%' AND resultado = 'enviado'`);
    await fijarReloj('2026-12-18T06:59:59');
    expect(await enviados()).toHaveLength(0);
    await fijarReloj('2026-12-18T07:00:00');
    await procesarTrabajos();
    const e = await enviados();
    expect(e).toHaveLength(200);
    expect(e.every((r) => r.h >= '07:00:00' && r.h <= '07:05:00')).toBe(true);
  }, 120_000);
});
