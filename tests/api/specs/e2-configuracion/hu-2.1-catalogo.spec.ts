import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { T, msg } from '@medireserva/mensajes';
import { auditoria, catalogo, cerrarBd, crearTurnos, get, idUsuario, post, put, reiniciar, sesion, sql } from '../../soporte/cliente';

describe('HU-2.1 Sedes, especialidades, médicos e IP de sedes @inc1', () => {
  beforeEach(reiniciar);
  afterAll(cerrarBd);

  it('TC-2.1-02 Rechazar una zona horaria no IANA @P3 @manual-api', async () => {
    const laura = await sesion('laura@clinica.com');
    const r = await post('/sedes', { nombre: 'Sede Oeste', direccion: 'Calle 1', ciudad: 'Bogotá', zona: 'Bogota/Colombia' }, { token: laura });
    expect(r.status).toBe(400);
    expect(r.body.mensaje).toBe(msg('MSG-09'));
    expect(await sql(`SELECT 1 FROM sede WHERE nombre = 'Sede Oeste'`)).toHaveLength(0);
  });

  it('TC-2.1-05 Desactivar una sede sin citas futuras @P3 @manual-api', async () => {
    const c = await catalogo();
    const laura = await sesion('laura@clinica.com');
    const r = await put(`/sedes/${c.sede('Sede Centro')}`, { activa: false }, { token: laura });
    expect(r.status).toBe(200);
    const despues = (await get('/catalogo')).body.sedes.find((s: { nombre: string }) => s.nombre === 'Sede Centro');
    expect(despues.activa).toBe(false);
  });

  it('TC-2.1-07 Registrar IP de sede IPv4, rango /28, IPv6 y rango IPv6 /64 @P3 @manual-api', async () => {
    const c = await catalogo();
    const laura = await sesion('laura@clinica.com');
    const sede = c.sede('Sede Sur');
    for (const ip of ['190.25.10.4', '190.25.10.0/28', '2800:e2:1::10', '2800:e2:1::/64']) {
      const r = await post(`/sedes/${sede}/ips`, { ip }, { token: laura });
      expect(r.status, ip).toBe(201);
    }
    expect((await get(`/sedes/${sede}/ips`, { token: laura })).body).toHaveLength(4);
    const ev = await auditoria(`accion LIKE '%IP%' AND resultado = 'Éxito'`);
    expect(ev).toHaveLength(4);
    expect(ev.every((e) => e.usuario_id && e.utc)).toBe(true);
  });

  it('TC-2.1-08 Rechazar un rango mayor que /28 y una IP mal formada @P3 @manual-api', async () => {
    const c = await catalogo();
    const laura = await sesion('laura@clinica.com');
    const sede = c.sede('Sede Sur');
    const a = await post(`/sedes/${sede}/ips`, { ip: '190.25.10.0/27' }, { token: laura });
    expect(a.status).toBe(400);
    expect(a.body.mensaje).toBe(msg('MSG-11'));
    const b = await post(`/sedes/${sede}/ips`, { ip: '190.25.300.4' }, { token: laura });
    expect(b.status).toBe(400);
    expect(b.body.mensaje).toBe(msg('MSG-12'));
    expect(await sql(`SELECT 1 FROM sede_ip WHERE sede_id = $1`, [sede])).toHaveLength(0);
  });

  it('TC-2.1-09 Impedir que un Administrador de sede registre IP @P3 @manual-api', async () => {
    const c = await catalogo();
    const adm = await sesion('adm.norte@clinica.com');
    const r = await post(`/sedes/${c.sede('Sede Norte')}/ips`, { ip: '190.25.10.5' }, { token: adm });
    expect(r.status).toBe(403);
    expect(await sql(`SELECT 1 FROM sede_ip WHERE cidr = '190.25.10.5/32'::inet`)).toHaveLength(0);
    expect((await auditoria(`resultado = 'Denegado'`)).length).toBeGreaterThan(0);
  });

  it('TC-2.1-10 Rechazar rangos IPv6 mayores que /64 @P3 @manual-api', async () => {
    const c = await catalogo();
    const laura = await sesion('laura@clinica.com');
    const sede = c.sede('Sede Norte');
    for (const ip of ['2800:e2:1::/63', '2800::/28']) {
      const r = await post(`/sedes/${sede}/ips`, { ip }, { token: laura });
      expect(r.status).toBe(400);
      expect(r.body.mensaje).toBe(msg('MSG-11'));
    }
    expect((await get(`/sedes/${sede}/ips`, { token: laura })).body).toHaveLength(1); // solo la semilla 190.25.10.4
  });

  it('TC-2.1-03 Asociar un médico a dos especialidades y dos sedes (parte API) @P3 @manual-api', async () => {
    const c = await catalogo();
    const laura = await sesion('laura@clinica.com');
    const nunez = c.medico('Núñez');
    const comb = ['Sede Norte', 'Sede Sur'].flatMap((s) => ['Dermatología', 'Medicina general'].map((e) => ({ especialidadId: c.esp(e), sedeId: c.sede(s) })));
    expect((await put(`/medicos/${nunez}/combinaciones`, { combinaciones: comb }, { token: laura })).status).toBe(200);
    const med = await sesion('dr.nunez@clinica.com');
    for (const k of comb) {
      const r = await put(`/agenda/${nunez}/plantilla`, { ...k, duracion: 20, vigenteDesde: '2026-12-21', franjas: [{ diaSemana: comb.indexOf(k) + 1, inicio: '08:00', fin: '09:00' }] }, { token: med });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
  });

  /** Citas Confirmadas futuras insertadas directamente (el flujo de pago se prueba en HU-5.2). */
  async function citasConfirmadas(medico: string, sede: string, esp: string, n: number) {
    const inicios = Array.from({ length: n }, (_, i) => `2026-12-${String(16 + Math.floor(i / 10)).padStart(2, '0')}T${String(8 + (i % 10)).padStart(2, '0')}:00`);
    const ts = await crearTurnos(medico, sede, esp, inicios);
    const ana = await idUsuario('ana@correo.com');
    for (const [i, t] of ts.entries()) {
      await sql(`UPDATE turno SET estado = 'Ocupado' WHERE id = $1`, [t]);
      await sql(`INSERT INTO cita (id, codigo, turno_id, paciente_id, estado, monto, creada_en, confirmada_en, actualizada_en) VALUES (gen_random_uuid(), $1, $2, $3, 'Confirmada', 85000, now(), now(), now())`, [`MR-2026-9${String(i).padStart(5, '0')}`, t, ana]);
    }
  }

  it('TC-2.1-04 Impedir desactivar una sede con citas futuras @P1', async () => {
    await citasConfirmadas('Núñez', 'Sede Norte', 'Dermatología', 30);
    const c = await catalogo();
    const laura = await sesion('laura@clinica.com');
    const r = await put(`/sedes/${c.sede('Sede Norte')}`, { activa: false }, { token: laura });
    expect(r.status).toBe(409);
    expect(r.body.mensaje).toBe('La sede tiene 30 citas futuras. Registra un cierre de sede primero');
    expect((await sql(`SELECT activa FROM sede WHERE nombre = 'Sede Norte'`))[0].activa).toBe(true);
  });

  it('TC-2.1-06 Impedir desactivar una especialidad con citas futuras @P2', async () => {
    await citasConfirmadas('Úsuga', 'Sede Norte', 'Pediatría', 4);
    const c = await catalogo();
    const laura = await sesion('laura@clinica.com');
    const r = await put(`/especialidades/${c.esp('Pediatría')}`, { activa: false }, { token: laura });
    expect(r.status).toBe(409);
    expect(r.body.mensaje).toContain('La especialidad tiene 4 citas futuras');
    expect((await sql(`SELECT activa FROM especialidad WHERE nombre = 'Pediatría'`))[0].activa).toBe(true);
  });
});
