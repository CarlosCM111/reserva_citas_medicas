import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { T } from '@medireserva/mensajes';
import { catalogo, cerrarBd, citaPagada, crearTurnos, fijarReloj, get, post, reiniciar, sesion, sql } from '../../soporte/cliente';

/** Evento de auditoría sembrado (como lo haría la aplicación) en la hora de Bogotá dada. */
async function evento(hora: string, d: { accion?: string; sede?: string | null; despues?: unknown; detalle?: unknown } = {}) {
  await sql(
    `INSERT INTO auditoria (id, utc, hora_sede, accion, entidad, sede_id, despues, resultado, detalle)
     VALUES (gen_random_uuid(), ($1::timestamp AT TIME ZONE 'America/Bogota'), $2, $3, 'prueba', $4, $5, 'Éxito', $6)`,
    [hora, hora.replace('T', ' '), d.accion ?? 'Evento de prueba', d.sede ?? null, d.despues ? JSON.stringify(d.despues) : null, d.detalle ? JSON.stringify(d.detalle) : null],
  );
}
/** Filas de datos del CSV (sin BOM, nota ni encabezado), separadas en celdas respetando las comillas. */
function filasCsv(texto: string): string[][] {
  const filas: string[][] = [];
  let fila: string[] = [];
  let celda = '';
  let q = false;
  const t = texto.replace(/^﻿/, '');
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) {
      if (ch === '"' && t[i + 1] === '"') {
        celda += '"';
        i++;
      } else if (ch === '"') q = false;
      else celda += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') {
      fila.push(celda);
      celda = '';
    } else if (ch === '\r' && t[i + 1] === '\n') {
      fila.push(celda);
      filas.push(fila);
      fila = [];
      celda = '';
      i++;
    } else celda += ch;
  }
  return filas;
}

describe('HU-9.2 Consultar y exportar la auditoría @inc5', () => {
  let laura: string;
  let c: Awaited<ReturnType<typeof catalogo>>;
  beforeEach(async () => {
    await reiniciar();
    await fijarReloj('2026-12-15T10:00:00');
    laura = await sesion('laura@clinica.com');
    c = await catalogo();
  });
  afterAll(cerrarBd);

  it('TC-9.2-01 Consultar el historial completo de una cita @P2', async () => {
    const ana = await sesion('ana@correo.com');
    const [t1, t2] = await crearTurnos('Núñez', 'Sede Norte', 'Dermatología', ['2026-12-18T09:00', '2026-12-21T10:00']);
    const x = await citaPagada(ana, t1);
    const r = await post(`/citas/${x.citaId}/reprogramacion/retener`, { turnoId: t2 }, { token: ana });
    await post(`/citas/${x.citaId}/reprogramacion/confirmar`, { retencionId: r.body.id }, { token: ana });
    await post(`/citas/${x.citaId}/cancelar`, {}, { token: ana });
    const h = await get(`/auditoria?cita=${x.codigo}`, { token: laura });
    expect(h.status).toBe(200);
    const acciones = h.body.map((e: any) => e.accion);
    for (const a of ['Retención de turno', 'Pago aprobado', 'Reprogramación de cita', 'Cancelación de cita']) expect(acciones).toContain(a);
    expect(acciones.indexOf('Retención de turno')).toBeLessThan(acciones.indexOf('Pago aprobado'));
    expect(acciones.indexOf('Pago aprobado')).toBeLessThan(acciones.indexOf('Reprogramación de cita'));
    expect(acciones.indexOf('Reprogramación de cita')).toBeLessThan(acciones.indexOf('Cancelación de cita'));
    const utc = h.body.map((e: any) => new Date(e.utc).getTime());
    expect([...utc].sort((a, b) => a - b)).toEqual(utc);
    const cancel = h.body.find((e: any) => e.accion === 'Cancelación de cita');
    expect(cancel).toMatchObject({ autor: 'ana@correo.com', rol: 'paciente' });
    expect(cancel.hora_sede).toBeTruthy();
  });

  it('TC-9.2-02 Limitar al Administrador de sede a su sede @P2 @seguridad', async () => {
    await evento('2026-12-10T09:00:00', { accion: 'Evento Norte', sede: c.sede('Sede Norte') });
    await evento('2026-12-10T09:00:00', { accion: 'Evento Sur', sede: c.sede('Sede Sur') });
    const adm = await sesion('adm.norte@clinica.com');
    const r = await get('/auditoria?desde=2026-12-01&hasta=2026-12-15', { token: adm });
    const acciones = r.body.map((e: any) => e.accion);
    expect(acciones).toContain('Evento Norte');
    expect(acciones).not.toContain('Evento Sur');
    expect(r.body.every((e: any) => e.sede_id === c.sede('Sede Norte'))).toBe(true);
    const f = await get(`/auditoria?sedeId=${c.sede('Sede Sur')}`, { token: adm });
    expect(f.status).toBe(403);
    expect(await sql(`SELECT 1 FROM auditoria WHERE accion = 'Consulta de auditoría' AND resultado = 'Denegado'`)).toHaveLength(1);
  });

  it('TC-9.2-03 Validar el rango de 90 días con extremos incluidos @P2 @borde', async () => {
    await evento('2026-09-01T00:00:00', { accion: 'Extremo inicial' });
    await evento('2026-11-29T23:59:00', { accion: 'Extremo final' });
    const ok = await get('/auditoria?desde=2026-09-01&hasta=2026-11-29', { token: laura });
    expect(ok.status).toBe(200);
    const acciones = ok.body.map((e: any) => e.accion);
    expect(acciones).toEqual(expect.arrayContaining(['Extremo inicial', 'Extremo final']));
    const no = await get('/auditoria?desde=2026-09-01&hasta=2026-11-30', { token: laura });
    expect(no.status).toBe(400);
    expect(no.body.mensaje).toBe(T.rangoAuditoria);
    expect(no.body.mensaje).toBe('El rango máximo es de 90 días');
  });

  it('TC-9.2-04 Exportar a CSV y auditar la exportación @P2', async () => {
    await evento('2026-12-05T10:00:00', { accion: 'Evento de diciembre' });
    const r = await get('/auditoria/exportar?desde=2026-12-01&hasta=2026-12-15', { token: laura });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('text/csv; charset=utf-8');
    const texto = String(r.body);
    // (fetch().text() quita el BOM UTF-8 que facilita abrir el CSV en Excel)
    const filas = filasCsv(texto);
    expect(filas[0][0]).toBe(T.notaCsv);
    expect(filas[1][0]).toBe('Fecha y hora (sede)');
    expect(filas.slice(2).map((f) => f[4])).toContain('Evento de diciembre');
    const [aud] = await sql(`SELECT detalle FROM auditoria WHERE accion = 'Exportación de auditoría'`);
    expect(aud.detalle.filtros).toEqual({ desde: '2026-12-01', hasta: '2026-12-15' });
  });

  it('TC-9.2-05 Neutralizar fórmulas en columnas de texto incluso con espacios iniciales @P2 @seguridad', async () => {
    const motivos: [string, string][] = [
      ['=HYPERLINK("http://x.co","clic")', `'=HYPERLINK("http://x.co","clic")`],
      ['  =1+1', `'  =1+1`],
      ['- Congreso médico', `'- Congreso médico`],
      ['+57 300', `'+57 300`],
      ['@SUM(A1)', `'@SUM(A1)`],
      ['Congreso', 'Congreso'],
    ];
    for (const [i, [m]] of motivos.entries()) await evento(`2026-12-05T10:0${i}:00`, { accion: `Bloqueo ${i}`, detalle: { motivo: m } });
    // Un bloqueo real con el motivo malicioso también llega a la exportación
    const med = await sesion('dr.nunez@clinica.com');
    await post('/bloqueos', { fecha: '2026-12-30', motivo: '=HYPERLINK("http://x.co","clic")' }, { token: med });
    const filas = filasCsv(String((await get('/auditoria/exportar?desde=2026-12-01&hasta=2026-12-15', { token: laura })).body)).slice(2);
    for (const [i, [, esperado]] of motivos.entries()) expect(filas.find((f) => f[4] === `Bloqueo ${i}`)![9]).toBe(esperado);
    expect(filas.find((f) => f[4] === 'Bloqueo de agenda')![9]).toBe(`'=HYPERLINK("http://x.co","clic")`);
  });

  it('TC-9.2-06 Neutralizar tabulación, CR y LF al inicio de una celda de texto @P3 @seguridad', async () => {
    for (const [i, m] of ['\t=1+1', '\r=1+1', '\n=1+1'].entries()) await evento(`2026-12-05T11:0${i}:00`, { accion: `Control ${i}`, detalle: { motivo: m } });
    const filas = filasCsv(String((await get('/auditoria/exportar?desde=2026-12-01&hasta=2026-12-15', { token: laura })).body)).slice(2);
    for (const i of [0, 1, 2]) expect(filas.find((f) => f[4] === `Control ${i}`)![9].startsWith("'")).toBe(true);
  });

  it('TC-9.2-07 Exportar montos negativos como números sin prefijo @P3', async () => {
    await evento('2026-12-05T12:00:00', { accion: 'Ajuste', despues: { monto: -85000 } });
    await evento('2026-12-05T12:01:00', { accion: 'Ajuste', despues: { monto: 85000 } });
    const texto = String((await get('/auditoria/exportar?desde=2026-12-01&hasta=2026-12-15', { token: laura })).body);
    expect(texto).toContain(',-85000,');
    expect(texto).not.toContain(`'-85000`);
    const montos = filasCsv(texto)
      .slice(2)
      .filter((f) => f[4] === 'Ajuste')
      .map((f) => Number(f[10]));
    expect(montos.reduce((a, b) => a + b, 0)).toBe(0);
  });
});
