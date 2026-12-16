import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { T } from '@medireserva/mensajes';
import {
  auditoria,
  cerrarBd,
  crearTurnos,
  del,
  fijarReloj,
  get,
  idUsuario,
  pacientesDePrueba,
  p95,
  pagar,
  pasarela,
  reiniciar,
  retener,
  sesion,
  sql,
  TARJETA,
} from '../../soporte/cliente';

const estadoTurno = async (id: string) => (await sql(`SELECT estado FROM turno WHERE id = $1`, [id]))[0].estado as string;
/** Cita existente para las reglas de HU-4.2 (insertada directamente: el flujo de pago se prueba en HU-5.2). */
async function citaConfirmada(correo: string, turnoId: string, codigo: string) {
  const u = await idUsuario(correo);
  await sql(`UPDATE turno SET estado = 'Ocupado' WHERE id = $1`, [turnoId]);
  await sql(
    `INSERT INTO cita (id, codigo, turno_id, paciente_id, estado, monto, creada_en, confirmada_en, actualizada_en)
     VALUES (gen_random_uuid(), $1, $2, $3, 'Confirmada', 85000, now(), now(), now())`,
    [codigo, turnoId, u],
  );
}

describe('HU-4.2 Retener el turno mientras se paga @inc2', () => {
  let ana: string;
  beforeEach(async () => {
    await reiniciar();
    await fijarReloj('2026-12-15T10:00:00');
    ana = await sesion('ana@correo.com');
  });
  afterAll(cerrarBd);

  it('TC-4.2-02 50 pacientes compiten por el mismo turno: 1 retención y 49 "acaba de ser tomado" @P1 @concurrencia', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00', '2026-12-18T09:20', '2026-12-18T09:40', '2026-12-18T10:00']);
    const tokens = await pacientesDePrueba('c50', Array.from({ length: 50 }, (_, i) => `+5730000${String(i).padStart(5, '0')}`));
    const res = await Promise.all(
      tokens.map(async (tk) => {
        const t0 = performance.now();
        const r = await retener(tk, t);
        return { r, ms: performance.now() - t0 };
      }),
    );
    const ok = res.filter((x) => x.r.status === 201);
    const tomados = res.filter((x) => x.r.status === 409);
    expect(ok).toHaveLength(1);
    expect(tomados).toHaveLength(49);
    expect(res.filter((x) => x.r.status >= 500)).toHaveLength(0);
    for (const x of tomados) {
      expect(x.r.body.mensaje).toBe(T.turnoTomado);
      expect(x.r.body.cercanos).toHaveLength(3);
    }
    expect((await sql(`SELECT count(*)::int n FROM retencion WHERE turno_id = $1`, [t]))[0].n).toBe(1);
    // p95 medido en el equipo local, no en AWS: el umbral de 500 ms se informa, la cifra oficial es de k6
    console.log(`TC-4.2-02 p95 local = ${Math.round(p95(res.map((x) => x.ms)))} ms`);
  });

  it('TC-4.2-03 Dos POST seguidos del mismo paciente devuelven la misma retención @P1 @concurrencia', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const a = retener(ana, t);
    await new Promise((r) => setTimeout(r, 150));
    const b = await retener(ana, t);
    const ra = await a;
    expect(ra.status).toBe(201);
    expect(b.status).toBe(201);
    expect(b.body.existente).toBe(true);
    expect(ra.body.id).toBe(b.body.id);
    expect((await sql(`SELECT count(*)::int n FROM retencion`))[0].n).toBe(1);
  });

  it('TC-4.2-14 Otro paciente retiene el turno antes del inicio de sesión @P1 @concurrencia', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00', '2026-12-18T09:20', '2026-12-18T09:40', '2026-12-18T10:00']);
    const luis = await sesion('luis@correo.com');
    expect((await retener(luis, t)).status).toBe(201);
    const r = await retener(ana, t);
    expect(r.status).toBe(409);
    expect(r.body.mensaje).toBe(T.turnoTomado);
    expect(r.body.cercanos.map((x: any) => x.hora)).toEqual(['09:20', '09:40', '10:00']);
  });

  it('TC-4.2-08 Máximo de 3 citas activas @P1', async () => {
    const ts = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-21T09:00', '2026-12-22T09:00', '2026-12-23T09:00']);
    const [obj] = await crearTurnos('Ortiz', 'Sede Norte', 'Dermatología', ['2026-12-18T10:00']);
    await citaConfirmada('ana@correo.com', ts[0], 'MR-2026-000900');
    await citaConfirmada('ana@correo.com', ts[1], 'MR-2026-000901');
    const con2 = await retener(ana, obj);
    expect(con2.status).toBe(201);
    await del(`/retenciones/${con2.body.id}`, { token: ana });
    await citaConfirmada('ana@correo.com', ts[2], 'MR-2026-000902');
    const con3 = await retener(ana, obj);
    expect(con3.status).toBe(409);
    expect(con3.body.mensaje).toBe('Alcanzaste el máximo de 3 citas activas');
  });

  it('TC-4.2-09 Misma hora y misma especialidad el mismo día @P1', async () => {
    const [ped] = await crearTurnos('Úsuga', 'Sede Norte', 'Pediatría', ['2026-12-18T10:00']);
    const [d10, d1020] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T10:00', '2026-12-18T10:20']);
    await citaConfirmada('ana@correo.com', ped, 'MR-2026-000910');
    const a = await retener(ana, d10);
    expect(a.status).toBe(409);
    expect(a.body.mensaje).toBe('Ya tienes una cita a esa hora');
    const contiguo = await retener(ana, d1020);
    expect(contiguo.status).toBe(201);
    // (b) otra cita de Dermatología ese día
    await reiniciar();
    await fijarReloj('2026-12-15T10:00:00');
    ana = await sesion('ana@correo.com');
    const [d15] = await crearTurnos('Ortiz', 'Sede Norte', 'Dermatología', ['2026-12-18T15:00']);
    const [n10] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T10:00']);
    await citaConfirmada('ana@correo.com', d15, 'MR-2026-000911');
    const b = await retener(ana, n10);
    expect(b.status).toBe(409);
    expect(b.body.mensaje).toBe('Ya tienes una cita de Dermatología ese día');
  });

  it('TC-4.2-10 Suspensión vigente hasta el último día incluido @P2', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2027-01-12T09:00']);
    await sql(`INSERT INTO suspension (id, usuario_id, hasta, motivo, creado_en) VALUES (gen_random_uuid(), $1, '2027-01-10', 'Inasistencias', now())`, [await idUsuario('ana@correo.com')]);
    await fijarReloj('2027-01-10T23:59:59');
    ana = await sesion('ana@correo.com');
    const a = await retener(ana, t);
    expect(a.status).toBe(409);
    expect(a.body.mensaje).toBe('Tu reserva en línea está suspendida hasta el 10/01/2027');
    await fijarReloj('2027-01-11T00:00:00');
    expect((await retener(ana, t)).status).toBe(201);
  });

  it('TC-4.2-11 Antelación mínima de 1 hora al retener @P2', async () => {
    const [t1] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-15T10:30']);
    const [t2] = await crearTurnos('Ortiz', 'Sede Norte', 'Dermatología', ['2026-12-15T10:30']);
    await fijarReloj('2026-12-15T09:29:59');
    ana = await sesion('ana@correo.com');
    expect((await retener(ana, t1)).status).toBe(201);
    const luis = await sesion('luis@correo.com');
    await fijarReloj('2026-12-15T09:45:00');
    const r = await retener(luis, t2);
    expect(r.status).toBe(409);
    expect(r.body.mensaje).toBe('Este turno empieza muy pronto para reservarlo en línea');
  });

  it('TC-4.2-12 La retención vence exactamente a los 10 minutos @P1', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const r = await retener(ana, t);
    await fijarReloj('2026-12-15T10:09:59');
    const a = await get(`/retenciones/${r.body.id}`, { token: ana });
    expect(a.body.estado).toBe('activa');
    expect(a.body.segundosRestantes).toBe(1);
    await fijarReloj('2026-12-15T10:10:00');
    const b = await get(`/retenciones/${r.body.id}`, { token: ana });
    expect(b.body.estado).toBe('expirada');
    expect(b.body.mensaje).toBe('Tu tiempo para confirmar terminó. El turno se liberó');
    expect(await estadoTurno(t)).toBe('Libre');
  });

  it('TC-4.2-15 Pago en verificación impide retener durante la ventana @P1', async () => {
    const [t1, t2] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00', '2026-12-21T09:00']);
    const r = await retener(ana, t1);
    await pasarela.control({ sinRespuesta: true });
    await fijarReloj('2026-12-15T10:03:00');
    const p = await pagar(ana, r.body.id, TARJETA.aprobada);
    expect(p.body.estado).toBe('En verificación');
    // El paso a verificación queda en la hora simulada del envío + PAR-07 (10 s): 10:03:10
    await pasarela.control({ sinRespuesta: false });
    await fijarReloj('2026-12-15T10:05:00');
    const a = await retener(ana, t2);
    expect(a.status).toBe(409);
    expect(a.body.mensaje).toBe(T.pagoEnVerificacionBloquea(30));
    await fijarReloj('2026-12-15T10:33:09');
    expect((await retener(ana, t2)).status).toBe(409);
    await fijarReloj('2026-12-15T10:33:10');
    expect((await retener(ana, t2)).status).toBe(201);
  }, 30_000);

  it('TC-5.1-05 Otro paciente no puede leer la retención @P1', async () => {
    const [t] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00']);
    const r = await retener(ana, t);
    const luis = await sesion('luis@correo.com');
    const x = await get(`/retenciones/${r.body.id}`, { token: luis });
    expect(x.status).toBe(403);
    expect(JSON.stringify(x.body)).not.toContain('Núñez');
    expect((await auditoria(`entidad_id = $1 AND resultado = 'Denegado'`, [r.body.id])).length).toBeGreaterThan(0);
  });

});
