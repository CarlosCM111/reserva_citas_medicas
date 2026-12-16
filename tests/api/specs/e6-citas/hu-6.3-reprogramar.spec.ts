import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { T } from '@medireserva/mensajes';
import {
  cambiarParametros,
  cerrarBd,
  citaEps,
  citaPagada,
  crearTurnos,
  estadoTurno,
  fijarConvenio,
  fijarReloj,
  get,
  post,
  reiniciar,
  retener,
  sesion,
  simEps,
  sql,
} from '../../soporte/cliente';

const retenerNuevo = (tk: string, cita: string, turnoId: string) => post(`/citas/${cita}/reprogramacion/retener`, { turnoId }, { token: tk });
const confirmar = (tk: string, cita: string, retencionId: string) => post(`/citas/${cita}/reprogramacion/confirmar`, { retencionId }, { token: tk });
const filaCita = async (id: string) => (await sql(`SELECT c.codigo, c.estado, c.reprogramaciones, c.monto, c.turno_id FROM cita c WHERE c.id = $1`, [id]))[0];
const recordatorios = async (id: string) =>
  (
    await sql(
      `SELECT to_char(programada_para AT TIME ZONE 'America/Bogota', 'DD/MM HH24:MI') AS h, resultado FROM notificacion WHERE cita_id = $1 AND plantilla LIKE 'recordatorio%' AND canal = 'correo' ORDER BY programada_para`,
      [id],
    )
  ).map((x) => `${x.h}${x.resultado ? ` (${x.resultado})` : ''}`);

describe('HU-6.3 Reprogramar mi cita @inc3', () => {
  let ana: string;
  /** Mueve el reloj simulado y renueva la sesión de Ana (la inactividad de 30 min la vence). */
  const reloj = async (h: string) => {
    await fijarReloj(h);
    ana = await sesion('ana@correo.com');
  };
  let original: string;
  let nuevo: string;
  let cita: { citaId: string; codigo: string; pagoId: string };
  beforeEach(async () => {
    await reiniciar();
    await reloj('2026-12-15T10:00:00');
    ana = await sesion('ana@correo.com');
    [original] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    [nuevo] = await crearTurnos('Peña', 'Sede Norte', 'Dermatología', ['2026-12-21T11:00']);
    cita = await citaPagada(ana, original);
  });
  afterAll(cerrarBd);

  it('TC-6.3-01 Intercambio atómico: mismo código y pago, contador 1, turno anterior Libre y recordatorios recalculados @P1', async () => {
    const r = await retenerNuevo(ana, cita.citaId, nuevo);
    expect(r.status).toBe(201);
    const c = await confirmar(ana, cita.citaId, r.body.id);
    expect(c.status).toBe(200);
    expect(c.body).toMatchObject({ codigo: 'MR-2026-000123', etiqueta: 'Reprogramada', fecha: '21/12/2026', hora: '11:00', reprogramaciones: 1 });
    const f = await filaCita(cita.citaId);
    expect(f).toMatchObject({ codigo: 'MR-2026-000123', estado: 'Confirmada', reprogramaciones: 1, monto: 85000, turno_id: nuevo });
    expect(await estadoTurno(original)).toBe('Libre');
    expect(await estadoTurno(nuevo)).toBe('Ocupado');
    expect((await sql(`SELECT cita_id FROM pago WHERE id = $1`, [cita.pagoId]))[0].cita_id).toBe(cita.citaId);
    expect(await recordatorios(cita.citaId)).toEqual([
      '17/12 09:00 (anulado: cita reprogramada)',
      '18/12 07:00 (anulado: cita reprogramada)',
      '20/12 11:00',
      '21/12 09:00',
    ]);
    expect((await sql(`SELECT count(*)::int n FROM notificacion WHERE plantilla = 'reprogramacion' AND cita_id = $1`, [cita.citaId]))[0].n).toBeGreaterThanOrEqual(1);
    const mis = await get('/mis-citas', { token: ana });
    expect(mis.body.citas[0].etiqueta).toBe('Reprogramada');
    expect(mis.body.citas[0].acciones).not.toContain('Reprogramar');
  });

  it('TC-6.3-02 Otro paciente tomó el turno: "Ese turno acaba de ser tomado" con alternativas y la cita original sigue @P1 @concurrencia', async () => {
    await crearTurnos('Peña', 'Sede Norte', 'Dermatología', ['2026-12-21T11:20']);
    const luis = await sesion('luis@correo.com');
    expect((await retener(luis, nuevo)).status).toBe(201);
    const r = await retenerNuevo(ana, cita.citaId, nuevo);
    expect(r.status).toBe(409);
    expect(r.body.mensaje).toBe('Ese turno acaba de ser tomado');
    expect(r.body.cercanos.length).toBeGreaterThanOrEqual(1);
    expect((await filaCita(cita.citaId)).estado).toBe('Confirmada');
  });

  it('TC-6.3-03 Error durante el intercambio: nada se aplica y el nuevo turno vuelve a Libre @P1', async () => {
    const r = await retenerNuevo(ana, cita.citaId, nuevo);
    await post('/qa/fallo', { punto: 'reprogramacion', activo: true });
    const c = await confirmar(ana, cita.citaId, r.body.id);
    await post('/qa/fallo', { punto: 'reprogramacion', activo: false });
    expect(c.status).toBe(500);
    expect(await filaCita(cita.citaId)).toMatchObject({ estado: 'Confirmada', reprogramaciones: 0, turno_id: original });
    expect(await estadoTurno(nuevo)).toBe('Libre');
    expect(await estadoTurno(original)).toBe('Ocupado');
    expect((await sql(`SELECT count(*)::int n FROM notificacion WHERE plantilla = 'reprogramacion'`))[0].n).toBe(0);
  });

  it('TC-6.3-04 Una segunda reprogramación se rechaza @P1', async () => {
    const r = await retenerNuevo(ana, cita.citaId, nuevo);
    await confirmar(ana, cita.citaId, r.body.id);
    const [otro] = await crearTurnos('Peña', 'Sede Norte', 'Dermatología', ['2026-12-22T11:00']);
    const s = await retenerNuevo(ana, cita.citaId, otro);
    expect(s.status).toBe(409);
    expect(s.body.mensaje).toBe('Esta cita ya fue reprogramada. Puedes cancelarla y reservar otra');
  });

  it('TC-6.3-05 Límite de 24 h en el borde exacto: 09:00:00 se aplica; 09:00:01 se rechaza @P1', async () => {
    const luis = await sesion('luis@correo.com');
    const [o2, n2] = await crearTurnos('Ortiz', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00', '2026-12-21T15:00']);
    const otra = await citaPagada(luis, o2);
    await reloj('2026-12-17T09:00:00');
    const r = await retenerNuevo(ana, cita.citaId, nuevo);
    expect((await confirmar(ana, cita.citaId, r.body.id)).status).toBe(200);
    await reloj('2026-12-17T09:00:01');
    const s = await retenerNuevo(await sesion('luis@correo.com'), otra.citaId, n2);
    expect(s.status).toBe(409);
    expect(s.body.mensaje).toBe('Solo puedes reprogramar con 24 horas de antelación');
  });

  it('TC-6.3-06 Otra sede u otra especialidad: mensajes exactos @P1', async () => {
    const [sur] = await crearTurnos('Núñez', 'Sede Sur', 'Dermatología', ['2026-12-21T11:00']);
    const [ped] = await crearTurnos("O'Connor", 'Sede Norte', 'Pediatría', ['2026-12-21T11:00']);
    const a = await retenerNuevo(ana, cita.citaId, sur);
    expect(a.body.mensaje).toBe('Solo puedes reprogramar en la misma sede. Para otra sede, cancela y reserva');
    const b = await retenerNuevo(ana, cita.citaId, ped);
    expect(b.body.mensaje).toBe('Solo puedes reprogramar en la misma especialidad');
    expect(await estadoTurno(sur)).toBe('Libre');
  });

  it('TC-6.3-07 Al confirmar ya no hay 24 h: se rechaza y el nuevo turno queda Libre @P1', async () => {
    await reloj('2026-12-17T08:55:00');
    const r = await retenerNuevo(ana, cita.citaId, nuevo);
    await reloj('2026-12-17T09:02:00');
    const c = await confirmar(ana, cita.citaId, r.body.id);
    expect(c.status).toBe(409);
    expect(c.body.mensaje).toBe('Ya no tienes 24 horas de antelación. Tu cita original se mantiene');
    expect(await estadoTurno(nuevo)).toBe('Libre');
    expect((await filaCita(cita.citaId)).turno_id).toBe(original);
  });

  it('TC-6.3-08 Solapamiento y misma especialidad en el día, sin contar la propia cita @P1', async () => {
    const [ped] = await crearTurnos("O'Connor", 'Sede Norte', 'Pediatría', ['2026-12-21T11:00']);
    const p = await citaPagada(ana, ped);
    const a = await retenerNuevo(ana, cita.citaId, nuevo);
    expect(a.body.mensaje).toBe('Ya tienes una cita a esa hora');
    await sql(`UPDATE cita SET estado = 'Cancelada por paciente' WHERE id = $1`, [p.citaId]);
    await sql(`UPDATE turno SET estado = 'Libre' WHERE id = $1`, [ped]);
    const [tarde, mismaHora] = await crearTurnos('Ortiz', 'Sede Norte', 'Dermatología', ['2026-12-21T15:00', '2026-12-18T10:00']);
    await citaPagada(ana, tarde);
    const b = await retenerNuevo(ana, cita.citaId, nuevo);
    expect(b.body.mensaje).toBe('Ya tienes una cita de Dermatología ese día');
    const c = await retenerNuevo(ana, cita.citaId, mismaHora);
    expect(c.status).toBe(201);
  });

  it('TC-6.3-09 Con 3 citas activas la reprogramación se permite @P1', async () => {
    const [a, b] = await crearTurnos("O'Connor", 'Sede Norte', 'Pediatría', ['2026-12-19T09:00', '2026-12-20T09:00']);
    await citaPagada(ana, a);
    await citaPagada(ana, b);
    const r = await retenerNuevo(ana, cita.citaId, nuevo);
    expect((await confirmar(ana, cita.citaId, r.body.id)).status).toBe(200);
    expect((await sql(`SELECT count(*)::int n FROM cita WHERE estado = 'Confirmada'`))[0].n).toBe(3);
  });

  it('TC-6.3-10 Pago En verificación lo impide; la suspensión no @P1', async () => {
    const [otro] = await crearTurnos('Ortiz', 'Sede Norte', 'Dermatología', ['2026-12-19T09:00']);
    const pid = '01900000-0000-7000-8000-000000000001';
    await sql(
      `INSERT INTO pago (id, paciente_id, turno_id, referencia, llave_idempotencia, intento_n, estado, monto, enviado_en, verificacion_desde, ventana_min, creado_en)
       SELECT $1, u.id, $2, 'REF-V', 'llave-v', 1, 'En verificación', 85000, $3, $3, 30, $3 FROM usuario u WHERE u.correo = 'ana@correo.com'`,
      [pid, otro, '2026-12-15T09:57:00-05'],
    );
    const a = await retenerNuevo(ana, cita.citaId, nuevo);
    expect(a.body.mensaje).toBe('Tenemos un pago tuyo en verificación. Podrás reprogramar cuando lo resolvamos (máximo 30 minutos)');
    await sql(`DELETE FROM pago WHERE id = $1`, [pid]);
    await sql(`INSERT INTO suspension (id, usuario_id, hasta, motivo, creado_en) SELECT gen_random_uuid(), id, '2027-01-10', 'inasistencias', now() FROM usuario WHERE correo = 'ana@correo.com'`);
    const b = await retenerNuevo(ana, cita.citaId, nuevo);
    expect((await confirmar(ana, cita.citaId, b.body.id)).status).toBe(200);
  });

  it('TC-6.3-11 y TC-4.2-05 Retener el turno de la reprogramación libera otra retención @P1', async () => {
    const [suelto] = await crearTurnos('Ortiz', 'Sede Norte', 'Dermatología', ['2026-12-19T09:00']);
    await retener(ana, suelto);
    expect(await estadoTurno(suelto)).toBe('Retenido');
    const r = await retenerNuevo(ana, cita.citaId, nuevo);
    expect(r.status).toBe(201);
    expect(await estadoTurno(suelto)).toBe('Libre');
    expect((await sql(`SELECT count(*)::int n FROM retencion WHERE estado = 'activa'`))[0].n).toBe(1);
  });

  it('TC-6.3-12 Conserva el precio pagado al reprogramar a otra vigencia de tarifa @P1', async () => {
    await sql(
      `INSERT INTO tarifa (id, especialidad_id, sede_id, valor, vigente_desde) SELECT gen_random_uuid(), e.id, s.id, 90000, '2027-01-01' FROM especialidad e, sede s WHERE e.nombre = 'Dermatología' AND s.nombre = 'Sede Norte'
       ON CONFLICT (especialidad_id, sede_id, vigente_desde) DO UPDATE SET valor = 90000`,
    );
    const [enero] = await crearTurnos('Peña', 'Sede Norte', 'Dermatología', ['2027-01-04T11:00']);
    const r = await retenerNuevo(ana, cita.citaId, enero);
    expect((await confirmar(ana, cita.citaId, r.body.id)).status).toBe(200);
    expect((await filaCita(cita.citaId)).monto).toBe(85000);
    await reloj('2027-01-02T09:00:00');
    expect((await get(`/citas/${cita.citaId}/cancelacion`, { token: ana })).body.texto).toBe('Te devolveremos 85.000 COP');
  });

  it('TC-6.3-13 Cita EPS: la autorización se revalida para la nueva fecha @P1', async () => {
    await fijarConvenio('EPS Andina', 'Dermatología', { valor: 17.5, autorizacion: true });
    const [o1, o2, o3] = await crearTurnos('Ortiz', 'Sede Norte', 'Dermatología', ['2026-12-19T09:00', '2026-12-19T10:00', '2026-12-19T11:00']);
    const [enero] = await crearTurnos('Peña', 'Sede Norte', 'Dermatología', ['2027-01-04T11:00']);
    const [n3] = await crearTurnos('Peña', 'Sede Norte', 'Dermatología', ['2026-12-22T11:00']);
    await sql(`UPDATE parametro_conjunto SET valores = jsonb_set(jsonb_set(valores, '{PAR-05b}', '3'), '{PAR-05a}', '5')`);
    const e1 = await citaEps(ana, o1, 'AUT-2026-778899');
    const r1 = await retenerNuevo(ana, e1.citaId, nuevo);
    expect((await confirmar(ana, e1.citaId, r1.body.id)).status).toBe(200);
    const e2 = await citaEps(ana, o2, 'AUT-2026-778899');
    const r2 = await retenerNuevo(ana, e2.citaId, enero);
    const c2 = await confirmar(ana, e2.citaId, r2.body.id);
    expect(c2.body.mensaje).toBe('Tu autorización no cubre la nueva fecha. Puedes cancelar y reservar de nuevo');
    expect(await estadoTurno(enero)).toBe('Libre');
    const e3 = await citaEps(ana, o3, 'AUT-2026-778899');
    await simEps.control({ modo: 'timeout' });
    const r3 = await retenerNuevo(ana, e3.citaId, n3);
    const c3 = await confirmar(ana, e3.citaId, r3.body.id);
    expect(c3.body.mensaje).toBe('No pudimos validar tu cobertura. Tu cita original se mantiene');
    expect(await estadoTurno(n3)).toBe('Libre');
    expect((await filaCita(e3.citaId)).turno_id).toBe(o3);
  }, 60_000);

  it('TC-6.3-14 La reprogramación conserva el PAR-11 de la confirmación original @P1', async () => {
    const [d22, d23] = await crearTurnos('Ortiz', 'Sede Norte', 'Dermatología', ['2026-12-22T09:00', '2026-12-23T09:00']);
    const x = await citaPagada(ana, d22);
    await reloj('2026-12-15T10:05:00');
    await cambiarParametros({ 'PAR-11': 50 });
    await reloj('2026-12-15T11:00:00');
    const r = await retenerNuevo(ana, x.citaId, d23);
    expect((await confirmar(ana, x.citaId, r.body.id)).status).toBe(200);
    await reloj('2026-12-22T10:00:00');
    expect((await get(`/citas/${x.citaId}/cancelacion`, { token: ana })).body.texto).toBe('Te devolveremos 0 COP');
    await cambiarParametros({ 'PAR-11': 100 });
  });

  it('La retención de una reprogramación no se puede pagar (conserva el pago original) @P1', async () => {
    const r = await retenerNuevo(ana, cita.citaId, nuevo);
    const p = await post(`/retenciones/${r.body.id}/pagos`, { token: 'tok_x' }, { token: ana });
    expect(p.status).toBe(409);
    expect(T.conflicto).toBe(p.body.mensaje);
  });
});
