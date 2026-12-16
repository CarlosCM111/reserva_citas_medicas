/**
 * HU-9.1 Auditoría de solo lectura por API (RF-016, S-97) y banderas de funcionalidad (D-14, T-0.8).
 */
import { All, Body, Controller, Get, HttpCode, Param, Put, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { RESULTADO, T } from '@medireserva/mensajes';
import { pool, q, tx, uno } from '../infra/db';
import { reloj } from '../infra/reloj';
import { err, NegocioError } from '../infra/errores';
import { auditar } from '../infra/auditoria';
import { actor, denegar, exigirRol, sesion, SesionActiva } from '../infra/sesion';
import { config } from '../config';
import { registrarManejador, encolar } from '../infra/trabajos';
import { fechaSede, instanteSede, sumarDias } from '@medireserva/dominio';

interface FiltrosAuditoria {
  accion?: string;
  desde?: string;
  hasta?: string;
  usuario?: string;
  paciente?: string;
  cita?: string;
  sedeId?: string;
  limite?: string;
}
interface FilaAuditoria {
  id: string;
  utc: Date;
  hora_sede: string;
  usuario_id: string | null;
  autor: string | null;
  rol: string | null;
  ip: string | null;
  accion: string;
  entidad: string | null;
  entidad_id: string | null;
  sede_id: string | null;
  sede: string | null;
  antes: any;
  despues: any;
  resultado: string;
  detalle: any;
}

const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const ZONA_AUD = 'America/Bogota';

/** Construye la consulta con los filtros de HU-9.2. Rango máximo de 90 días con ambos extremos incluidos (EC-V2-07). */
async function consultaAuditoria(s: SesionActiva, f: FiltrosAuditoria): Promise<{ sql: string; params: unknown[] }> {
  const params: unknown[] = [];
  const cond: string[] = [];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  if (f.desde && f.hasta && FECHA.test(f.desde) && FECHA.test(f.hasta)) {
    const diasIncluidos = Math.round((Date.parse(f.hasta) - Date.parse(f.desde)) / 86_400_000) + 1;
    if (diasIncluidos > 90) throw err.dato(T.rangoAuditoria, 'RANGO');
    if (diasIncluidos < 1) throw err.dato(T.finPosterior, 'RANGO');
  }
  if (f.desde) cond.push(`a.utc >= ${p(FECHA.test(f.desde) ? instanteSede(f.desde, '00:00', ZONA_AUD) : new Date(f.desde))}`);
  if (f.hasta) cond.push(FECHA.test(f.hasta) ? `a.utc < ${p(instanteSede(sumarDias(f.hasta, 1), '00:00', ZONA_AUD))}` : `a.utc <= ${p(new Date(f.hasta))}`);
  if (f.accion) cond.push(`a.accion = ${p(f.accion)}`);
  if (f.usuario) cond.push(`a.usuario_id = (SELECT id FROM usuario WHERE correo = ${p(f.usuario.trim().toLowerCase())})`);
  if (f.paciente) {
    const pid = p(f.paciente.trim().toLowerCase());
    cond.push(`(a.usuario_id = (SELECT id FROM usuario WHERE correo = ${pid}) OR a.entidad_id IN (
      SELECT id::text FROM usuario WHERE correo = ${pid}
      UNION SELECT x.id::text FROM cita x JOIN usuario u ON u.id = x.paciente_id WHERE u.correo = ${pid}
      UNION SELECT g.id::text FROM pago g JOIN usuario u ON u.id = g.paciente_id WHERE u.correo = ${pid}))`);
  }
  if (f.cita) {
    const cod = p(f.cita.trim().toUpperCase());
    cond.push(`a.entidad_id IN (
      SELECT x.id::text FROM cita x WHERE x.codigo = ${cod}
      UNION SELECT x.retencion_id::text FROM cita x WHERE x.codigo = ${cod} AND x.retencion_id IS NOT NULL
      UNION SELECT g.id::text FROM pago g JOIN cita x ON x.id = g.cita_id WHERE x.codigo = ${cod})`);
  }
  if (f.sedeId) {
    if (s.rol === 'admin_sede' && !s.sedes.includes(f.sedeId)) await denegar(s, 'Consulta de auditoría', 'sede', f.sedeId);
    cond.push(`a.sede_id = ${p(f.sedeId)}`);
  }
  if (s.rol === 'admin_sede') cond.push(`a.sede_id = ANY(${p(s.sedes)})`);
  return {
    sql: `SELECT a.id, a.utc, a.hora_sede, a.usuario_id, u.correo AS autor, a.rol, a.ip, a.accion, a.entidad, a.entidad_id, a.sede_id, se.nombre AS sede,
            a.antes, a.despues, a.resultado, a.detalle
          FROM auditoria a LEFT JOIN usuario u ON u.id = a.usuario_id LEFT JOIN sede se ON se.id = a.sede_id
          ${cond.length ? 'WHERE ' + cond.join(' AND ') : ''} ORDER BY a.utc, a.orden`,
    params,
  };
}

/** Celda de texto: apóstrofo si el primer carácter distinto de espacio es =, +, -, @, tabulación, CR o LF (S-86). */
export function celdaTexto(v: unknown): string {
  let t = v === null || v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v);
  if (/^[ ]*[=+\-@\t\r\n]/.test(t)) t = `'${t}`;
  return `"${t.replace(/"/g, '""')}"`;
}

/** Celda numérica: número sin prefijo (también negativo) o vacía. */
export function celdaNumero(v: unknown): string {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isFinite(n) ? String(n) : '';
}

export function csvAuditoria(filas: FilaAuditoria[]): string {
  const enc = ['Fecha y hora (sede)', 'Usuario', 'Rol', 'IP', 'Acción', 'Entidad', 'Id de la entidad', 'Sede', 'Resultado', 'Motivo', 'Monto', 'Antes', 'Después', 'Detalle'];
  const lineas = [celdaTexto(T.notaCsv), enc.map(celdaTexto).join(',')];
  for (const f of filas) {
    const motivo = f.detalle?.motivo ?? f.despues?.motivo ?? null;
    const monto = f.despues?.monto ?? f.detalle?.monto ?? f.despues?.reembolso ?? null;
    lineas.push(
      [
        celdaTexto(f.hora_sede),
        celdaTexto(f.autor),
        celdaTexto(f.rol),
        celdaTexto(f.ip),
        celdaTexto(f.accion),
        celdaTexto(f.entidad),
        celdaTexto(f.entidad_id),
        celdaTexto(f.sede),
        celdaTexto(f.resultado),
        celdaTexto(motivo),
        celdaNumero(monto),
        celdaTexto(f.antes),
        celdaTexto(f.despues),
        celdaTexto(f.detalle),
      ].join(','),
    );
  }
  return '﻿' + lineas.join('\r\n') + '\r\n';
}

@Controller()
export class AuditoriaController {
  /** HU-9.2: consulta con filtros (fechas, usuario, paciente, cita, acción y sede), en orden cronológico. */
  @Get('auditoria')
  async listar(@Query() f: FiltrosAuditoria, @Req() req: Request) {
    const s = await exigirRol(req, ['admin_sede', 'admin_general'], 'Consulta de auditoría', 'auditoria');
    const { sql, params } = await consultaAuditoria(s, f);
    const limite = Math.min(Number(f.limite) || 200, 1000);
    return q(pool, `${sql} LIMIT ${limite}`, params);
  }

  /** Exportación CSV segura (S-57, S-86): texto neutralizado, números sin prefijo y nota de cabecera; queda auditada. */
  @Get('auditoria/exportar')
  async exportar(@Query() f: FiltrosAuditoria, @Req() req: Request, @Res() res: Response) {
    const s = await exigirRol(req, ['admin_sede', 'admin_general'], 'Exportación de auditoría', 'auditoria');
    const { sql, params } = await consultaAuditoria(s, f);
    const filas = await q<FilaAuditoria>(pool, `${sql} LIMIT 50000`, params);
    const filtros = Object.fromEntries(Object.entries(f).filter(([k, v]) => v && k !== 'limite'));
    await auditar(actor(s), { accion: 'Exportación de auditoría', entidad: 'auditoria', detalle: { filtros, filas: filas.length }, resultado: RESULTADO.exito });
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', `attachment; filename="auditoria.csv"`);
    res.send(csvAuditoria(filas));
  }

  @Get('auditoria/:id')
  async ver(@Param('id') id: string, @Req() req: Request) {
    await exigirRol(req, ['admin_sede', 'admin_general'], 'Consulta de auditoría', 'auditoria', id);
    return (await uno(pool, 'SELECT * FROM auditoria WHERE id::text = $1', [id])) ?? {};
  }

  /** PUT, PATCH y DELETE sobre un evento responden 405 y el intento queda registrado (S-97). */
  @All('auditoria/:id')
  async noPermitido(@Param('id') id: string, @Req() req: Request) {
    let a = { usuarioId: null as string | null, rol: null as string | null, ip: req.ip ?? null };
    try {
      const s = await sesion(req);
      a = actor(s);
    } catch {
      /* sin sesión: igual se registra */
    }
    await auditar(a, { accion: `Intento de ${req.method} sobre auditoría`, entidad: 'auditoria', entidadId: id, resultado: RESULTADO.rechazado });
    throw new NegocioError(405, T.metodoNoPermitido, 'METODO');
  }

  @Get('admin/banderas')
  async banderas(@Req() req: Request) {
    await exigirRol(req, ['admin_general'], 'Consulta de banderas');
    return q(pool, 'SELECT nombre, activa, entorno, cambiado_en FROM bandera_funcionalidad WHERE entorno = $1', [config.entorno]);
  }

  @Put('admin/banderas/:nombre')
  @HttpCode(200)
  async cambiarBandera(@Param('nombre') nombre: string, @Body() b: { activa?: boolean }, @Req() req: Request) {
    const s = await exigirRol(req, ['admin_general'], 'Cambio de bandera', 'bandera', nombre);
    if (typeof b?.activa !== 'boolean') throw err.dato('Indica si la bandera queda activa', 'BANDERA');
    const antes = await uno<{ activa: boolean }>(pool, 'SELECT activa FROM bandera_funcionalidad WHERE nombre = $1 AND entorno = $2', [nombre, config.entorno]);
    if (!antes) throw err.dato('Bandera desconocida', 'BANDERA');
    await tx(async (c) => {
      await c.query('UPDATE bandera_funcionalidad SET activa = $3, cambiado_por = $4, cambiado_en = $5 WHERE nombre = $1 AND entorno = $2', [nombre, config.entorno, b.activa, s.usuarioId, reloj.now()]);
      await auditar(actor(s), { accion: 'Cambio de bandera', entidad: 'bandera', entidadId: nombre, antes, despues: { activa: b.activa }, resultado: RESULTADO.exito }, c);
    });
    return { nombre, activa: b.activa };
  }
}

export async function banderaActiva(nombre: string): Promise<boolean> {
  return !!(await uno<{ activa: boolean }>(pool, 'SELECT activa FROM bandera_funcionalidad WHERE nombre = $1 AND entorno = $2', [nombre, config.entorno]))?.activa;
}

/** Retención de 5 años (RNF-011): crea particiones futuras y purga solo lo que supera 5 años. */
registrarManejador('auditoria.mantenimiento', async (_p, ctx) => {
  const ahora = reloj.now();
  await pool.query(`SELECT crear_particiones_auditoria(($1::timestamptz - interval '1 month')::date, ($1::timestamptz + interval '13 months')::date)`, [ahora]).catch(() => undefined);
  await pool.query('SELECT purgar_auditoria($1)', [ahora]).catch(() => undefined);
  const siguiente = instanteSede(sumarDias(fechaSede(ctx.ejecutarEn, 'America/Bogota'), 1), '03:00:00', 'America/Bogota');
  await encolar(pool, 'auditoria.mantenimiento', {}, { ejecutarEn: siguiente, claveUnica: `auditoria.mantenimiento:${siguiente.toISOString()}` });
});
