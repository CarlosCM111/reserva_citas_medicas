/**
 * HU-2.1 Gestionar sedes, especialidades y médicos (RF-018, RF-009, S-81, S-107).
 */
import { Body, Controller, Get, HttpCode, Param, Post, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import { validarIpSede, zonaValida } from '@medireserva/dominio';
import { msg, RESULTADO, T } from '@medireserva/mensajes';
import { pool, q, tx, uno } from '../infra/db';
import { reloj } from '../infra/reloj';
import { err } from '../infra/errores';
import { auditar } from '../infra/auditoria';
import { actor, denegar, exigirRol } from '../infra/sesion';
import { esUuid, uuid7 } from '../infra/util';
import { citasFuturas } from '../agenda/dependencias';

@Controller()
export class CatalogoController {
  /** Catálogo público (sedes y especialidades activas, médicos con sus combinaciones). */
  @Get('catalogo')
  async catalogo() {
    const sedes = await q(pool, 'SELECT id, nombre, direccion, ciudad, zona_iana AS zona, activa FROM sede ORDER BY nombre COLLATE es_icu');
    const especialidades = await q(pool, 'SELECT id, nombre, activa FROM especialidad ORDER BY nombre COLLATE es_icu');
    const medicos = await q(
      pool,
      `SELECT m.id, m.nombre, m.activo, m.usuario_id AS "usuarioId",
              COALESCE(json_agg(json_build_object('especialidadId', mes.especialidad_id, 'sedeId', mes.sede_id) ORDER BY mes.sede_id, mes.especialidad_id) FILTER (WHERE mes.medico_id IS NOT NULL), '[]') AS combinaciones
       FROM medico m LEFT JOIN medico_especialidad_sede mes ON mes.medico_id = m.id
       GROUP BY m.id ORDER BY m.nombre COLLATE es_icu`,
    );
    return { sedes, especialidades, medicos };
  }

  @Post('sedes')
  @HttpCode(201)
  async crearSede(@Body() b: { nombre?: string; direccion?: string; ciudad?: string; zona?: string }, @Req() req: Request) {
    const s = await exigirRol(req, ['admin_general'], 'Alta de sede', 'sede');
    if (!b?.nombre?.trim() || !b?.direccion?.trim() || !b?.ciudad?.trim()) throw err.dato('Completa nombre, dirección y ciudad', 'SEDE');
    if (!zonaValida(b.zona)) {
      await auditar(actor(s), { accion: 'Alta de sede', entidad: 'sede', resultado: RESULTADO.rechazado, despues: b });
      throw err.dato(msg('MSG-09'), 'ZONA');
    }
    const id = uuid7();
    await tx(async (c) => {
      await c.query('INSERT INTO sede (id, nombre, direccion, ciudad, zona_iana) VALUES ($1,$2,$3,$4,$5)', [id, b.nombre!.trim(), b.direccion!.trim(), b.ciudad!.trim(), b.zona]);
      await auditar(actor(s), { accion: 'Alta de sede', entidad: 'sede', entidadId: id, sedeId: id, despues: b, resultado: RESULTADO.exito }, c);
    });
    return { id, mensaje: 'Sede creada' };
  }

  @Put('sedes/:id')
  async editarSede(@Param('id') id: string, @Body() b: { activa?: boolean; nombre?: string; direccion?: string }, @Req() req: Request) {
    const s = await exigirRol(req, ['admin_general'], 'Edición de sede', 'sede', id);
    if (!esUuid(id) || !(await uno(pool, 'SELECT 1 FROM sede WHERE id = $1', [id]))) await denegar(s, 'Edición de sede', 'sede', id);
    if (b?.activa === false) {
      const n = await citasFuturas(pool, { sedeId: id }, reloj.now());
      if (n > 0) {
        await auditar(actor(s), { accion: 'Desactivación de sede', entidad: 'sede', entidadId: id, sedeId: id, resultado: RESULTADO.rechazado, detalle: { citasFuturas: n } });
        throw err.conflicto(T.sedeConCitas(n), 'CITAS_FUTURAS');
      }
    }
    await tx(async (c) => {
      const antes = await uno(c, 'SELECT nombre, direccion, activa FROM sede WHERE id = $1', [id]);
      if (typeof b?.activa === 'boolean') await c.query('UPDATE sede SET activa = $2 WHERE id = $1', [id, b.activa]);
      if (b?.nombre?.trim()) await c.query('UPDATE sede SET nombre = $2 WHERE id = $1', [id, b.nombre.trim()]);
      if (b?.direccion?.trim()) await c.query('UPDATE sede SET direccion = $2 WHERE id = $1', [id, b.direccion.trim()]);
      await auditar(actor(s), { accion: 'Edición de sede', entidad: 'sede', entidadId: id, sedeId: id, antes, despues: b, resultado: RESULTADO.exito }, c);
    });
    return { mensaje: 'Sede actualizada' };
  }

  /** IP públicas de una sede (solo Administrador general, S-81; CIDR acotado, S-107). */
  @Get('sedes/:id/ips')
  async ips(@Param('id') id: string, @Req() req: Request) {
    await exigirRol(req, ['admin_general'], 'Consulta de IP de sede', 'sede', id);
    return q(pool, 'SELECT id, cidr::text AS cidr FROM sede_ip WHERE sede_id = $1 ORDER BY creado_en', [id]);
  }

  @Post('sedes/:id/ips')
  @HttpCode(201)
  async agregarIp(@Param('id') id: string, @Body() b: { ip?: string }, @Req() req: Request) {
    const s = await exigirRol(req, ['admin_general'], 'Registro de IP de sede', 'sede', id);
    if (!esUuid(id) || !(await uno(pool, 'SELECT 1 FROM sede WHERE id = $1', [id]))) await denegar(s, 'Registro de IP de sede', 'sede', id);
    const v = validarIpSede(b?.ip);
    if (!v.ok) {
      await auditar(actor(s), { accion: 'Registro de IP de sede', entidad: 'sede', entidadId: id, sedeId: id, despues: b, resultado: RESULTADO.rechazado });
      throw err.dato(msg(v.error), v.error);
    }
    const ipId = uuid7();
    await tx(async (c) => {
      await c.query('INSERT INTO sede_ip (id, sede_id, cidr, creado_por, creado_en) VALUES ($1,$2,$3::inet,$4,$5) ON CONFLICT DO NOTHING', [
        ipId,
        id,
        `${v.ip}/${v.prefijo}`,
        s.usuarioId,
        reloj.now(),
      ]);
      await auditar(actor(s), { accion: 'Registro de IP de sede', entidad: 'sede', entidadId: id, sedeId: id, despues: { ip: `${v.ip}/${v.prefijo}` }, resultado: RESULTADO.exito }, c);
    });
    return { id: ipId, mensaje: 'IP registrada' };
  }

  @Post('especialidades')
  @HttpCode(201)
  async crearEspecialidad(@Body() b: { nombre?: string }, @Req() req: Request) {
    const s = await exigirRol(req, ['admin_general'], 'Alta de especialidad', 'especialidad');
    if (!b?.nombre?.trim()) throw err.dato('Escribe el nombre de la especialidad', 'NOMBRE');
    const id = uuid7();
    await tx(async (c) => {
      await c.query('INSERT INTO especialidad (id, nombre) VALUES ($1,$2)', [id, b.nombre!.trim()]);
      await auditar(actor(s), { accion: 'Alta de especialidad', entidad: 'especialidad', entidadId: id, despues: b, resultado: RESULTADO.exito }, c);
    });
    return { id, mensaje: 'Especialidad creada' };
  }

  @Put('especialidades/:id')
  async editarEspecialidad(@Param('id') id: string, @Body() b: { activa?: boolean }, @Req() req: Request) {
    const s = await exigirRol(req, ['admin_general'], 'Edición de especialidad', 'especialidad', id);
    if (!esUuid(id) || !(await uno(pool, 'SELECT 1 FROM especialidad WHERE id = $1', [id]))) await denegar(s, 'Edición de especialidad', 'especialidad', id);
    if (b?.activa === false) {
      const n = await citasFuturas(pool, { especialidadId: id }, reloj.now());
      if (n > 0) {
        await auditar(actor(s), { accion: 'Desactivación de especialidad', entidad: 'especialidad', entidadId: id, resultado: RESULTADO.rechazado, detalle: { citasFuturas: n } });
        throw err.conflicto(msg('MSG-10', { N: n }), 'CITAS_FUTURAS');
      }
    }
    await tx(async (c) => {
      if (typeof b?.activa === 'boolean') await c.query('UPDATE especialidad SET activa = $2 WHERE id = $1', [id, b.activa]);
      await auditar(actor(s), { accion: 'Edición de especialidad', entidad: 'especialidad', entidadId: id, despues: b, resultado: RESULTADO.exito }, c);
    });
    return { mensaje: 'Especialidad actualizada' };
  }

  /** Asociar un médico a especialidades y sedes (multi-sede). */
  @Put('medicos/:id/combinaciones')
  async combinaciones(@Param('id') id: string, @Body() b: { combinaciones?: { especialidadId: string; sedeId: string }[] }, @Req() req: Request) {
    const s = await exigirRol(req, ['admin_sede', 'admin_general'], 'Edición de médico', 'medico', id);
    if (!esUuid(id) || !(await uno(pool, 'SELECT 1 FROM medico WHERE id = $1', [id]))) await denegar(s, 'Edición de médico', 'medico', id);
    const comb = (b?.combinaciones ?? []).filter((x) => esUuid(x.especialidadId) && esUuid(x.sedeId));
    if (s.rol === 'admin_sede' && comb.some((x) => !s.sedes.includes(x.sedeId))) await denegar(s, 'Edición de médico', 'medico', id);
    await tx(async (c) => {
      await c.query('DELETE FROM medico_especialidad_sede WHERE medico_id = $1', [id]);
      for (const x of comb) await c.query('INSERT INTO medico_especialidad_sede VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [id, x.especialidadId, x.sedeId]);
      await auditar(actor(s), { accion: 'Edición de médico', entidad: 'medico', entidadId: id, despues: comb, resultado: RESULTADO.exito }, c);
    });
    return { mensaje: 'Médico actualizado' };
  }
}
