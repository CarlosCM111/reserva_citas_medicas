/**
 * HU-9.1 Auditoría de solo lectura por API (RF-016, S-97) y banderas de funcionalidad (D-14, T-0.8).
 */
import { All, Body, Controller, Get, HttpCode, Param, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { RESULTADO, T } from '@medireserva/mensajes';
import { pool, q, tx, uno } from '../infra/db';
import { reloj } from '../infra/reloj';
import { err, NegocioError } from '../infra/errores';
import { auditar } from '../infra/auditoria';
import { actor, exigirRol, sesion } from '../infra/sesion';
import { config } from '../config';
import { registrarManejador, encolar } from '../infra/trabajos';
import { fechaSede, instanteSede, sumarDias } from '@medireserva/dominio';

@Controller()
export class AuditoriaController {
  @Get('auditoria')
  async listar(@Query() f: { accion?: string; desde?: string; hasta?: string; limite?: string }, @Req() req: Request) {
    const s = await exigirRol(req, ['admin_sede', 'admin_general'], 'Consulta de auditoría', 'auditoria');
    const params: unknown[] = [];
    const cond: string[] = [];
    if (f.accion) {
      params.push(f.accion);
      cond.push(`accion = $${params.length}`);
    }
    if (f.desde) {
      params.push(new Date(f.desde));
      cond.push(`utc >= $${params.length}`);
    }
    if (f.hasta) {
      params.push(new Date(f.hasta));
      cond.push(`utc <= $${params.length}`);
    }
    if (s.rol === 'admin_sede') {
      params.push(s.sedes);
      cond.push(`sede_id = ANY($${params.length})`);
    }
    const limite = Math.min(Number(f.limite) || 200, 1000);
    return q(
      pool,
      `SELECT id, utc, hora_sede, usuario_id, rol, ip, accion, entidad, entidad_id, sede_id, antes, despues, resultado, detalle
       FROM auditoria ${cond.length ? 'WHERE ' + cond.join(' AND ') : ''} ORDER BY utc DESC LIMIT ${limite}`,
      params,
    );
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
