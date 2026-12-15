/**
 * HU-2.5 Parámetros con validación cruzada y guardado atómico versionado (RF-019, S-72, EC-V3-09).
 */
import { Body, Controller, Get, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import { corridasIntermedias, DEFINICIONES, ErrorParametros, Parametros, validarCambios } from '@medireserva/dominio';
import { RESULTADO, T } from '@medireserva/mensajes';
import { pool, tx, uno } from '../infra/db';
import { reloj } from '../infra/reloj';
import { err } from '../infra/errores';
import { parametrosVigentes } from '../infra/parametros';
import { auditar } from '../infra/auditoria';
import { actor, exigirRol, sesion } from '../infra/sesion';

@Controller('parametros')
export class ParametrosController {
  @Get()
  async ver(@Req() req: Request) {
    await sesion(req);
    const v = await parametrosVigentes(pool);
    return {
      version: v.version,
      valores: v.valores,
      definiciones: DEFINICIONES,
      corridasIntermedias: corridasIntermedias(v.valores['PAR-08c'] as number),
    };
  }

  @Put()
  async guardar(@Body() b: { version?: number; cambios?: Parametros }, @Req() req: Request) {
    const s = await exigirRol(req, ['admin_general'], 'Cambio de parámetros', 'parametros');
    const cambios = b?.cambios && typeof b.cambios === 'object' ? b.cambios : {};
    return tx(async (c) => {
      // Bloqueo del conjunto vigente para serializar guardados concurrentes
      await c.query('LOCK TABLE parametro_conjunto IN SHARE ROW EXCLUSIVE MODE');
      const actual = await parametrosVigentes(c);
      if (typeof b?.version !== 'number' || b.version !== actual.version) {
        await auditar(actor(s), { accion: 'Cambio de parámetros', entidad: 'parametros', antes: { version: actual.version }, despues: { version: b?.version, cambios }, resultado: RESULTADO.rechazado, detalle: { motivo: 'versión vieja' } });
        throw err.conflicto(T.parametrosCambiaron, 'VERSION_VIEJA', { version: actual.version });
      }
      let nuevo: Parametros;
      try {
        nuevo = validarCambios(actual.valores, cambios);
      } catch (e) {
        if (!(e instanceof ErrorParametros)) throw e;
        // Se audita el rechazo en una transacción aparte para que quede aunque esta se deshaga
        await auditar(actor(s), {
          accion: 'Cambio de parámetros',
          entidad: 'parametros',
          antes: Object.fromEntries(Object.keys(cambios).map((k) => [k, actual.valores[k]])),
          despues: cambios,
          resultado: RESULTADO.rechazado,
          detalle: { reglas: e.reglas, mensaje: e.mensaje },
        });
        throw err.dato(e.mensaje, 'PARAMETROS', { reglas: e.reglas });
      }
      const ahora = reloj.now();
      const version = actual.version + 1;
      await c.query('INSERT INTO parametro_conjunto (version, valores, autor, creado_en) VALUES ($1,$2,$3,$4)', [version, JSON.stringify(nuevo), s.usuarioId, ahora]);
      await auditar(actor(s), {
        accion: 'Cambio de parámetros',
        entidad: 'parametros',
        entidadId: String(version),
        antes: Object.fromEntries(Object.keys(cambios).map((k) => [k, actual.valores[k]])),
        despues: cambios,
        resultado: RESULTADO.exito,
      }, c);
      return { mensaje: T.parametrosGuardados, version, guardadoEn: ahora.toISOString(), corridasIntermedias: corridasIntermedias(nuevo['PAR-08c'] as number) };
    });
  }
}

export async function versionParametros(): Promise<number> {
  return (await uno<{ v: number }>(pool, 'SELECT max(version) AS v FROM parametro_conjunto'))?.v ?? 0;
}
