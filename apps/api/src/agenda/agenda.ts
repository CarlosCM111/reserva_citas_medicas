/**
 * HU-3.1 Configurar horario de atención (RF-007, RNF-010, S-28, S-29, PAR-03, PAR-18).
 */
import { Body, Controller, Get, Param, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import {
  cruce,
  DIAS,
  diaSemana,
  fechaIsoValida,
  fechaSede,
  FranjaPlantilla,
  generarTurnos,
  iniciosDeFranja,
  instanteSede,
  sumarDias,
  validarFranja,
} from '@medireserva/dominio';
import { formatoCOP, formatoFecha, formatoHora, msg, RESULTADO, T } from '@medireserva/mensajes';
import { Db, pool, q, tx, uno } from '../infra/db';
import { reloj } from '../infra/reloj';
import { err } from '../infra/errores';
import { par } from '../infra/parametros';
import { auditar } from '../infra/auditoria';
import { actor, denegar, exigirRol, SesionActiva } from '../infra/sesion';
import { esUuid, uuid7 } from '../infra/util';
import { registrarManejador, encolar } from '../infra/trabajos';
import { aplicarImpacto, evaluarImpacto } from '../reservas/afectadas';

const MENSAJES_FRANJA = {
  duracionRango: T.duracionRango,
  duracionMultiplo: T.duracionMultiplo,
  horasMultiplo: msg('MSG-15'),
  finPosterior: T.finPosterior,
  formato: 'Revisa el día y las horas del horario',
};

interface Plantilla {
  id: string;
  medico_id: string;
  sede_id: string;
  especialidad_id: string;
  duracion: number;
  vigente_desde: string;
  franjas: FranjaPlantilla[];
  version: number;
  /** Plantilla anterior, vigente hasta el día previo a vigente_desde (HU-3.4). */
  anterior?: { duracion: number; franjas: FranjaPlantilla[]; vigente_desde: string } | null;
}

/** Pertenencia: médico dueño, administrador de la sede o administrador general (RF-009). */
async function puedeEditar(s: SesionActiva, medicoId: string, sedeId?: string): Promise<boolean> {
  if (s.rol === 'admin_general') return true;
  if (s.rol === 'medico') return s.medicoId === medicoId;
  if (s.rol === 'admin_sede') return !!sedeId && s.sedes.includes(sedeId);
  return false;
}

/** Genera (o regenera) los turnos libres de una plantilla hasta el horizonte PAR-03. */
export async function generarParaPlantilla(c: Db, p: Plantilla): Promise<number> {
  const ahora = reloj.now();
  const sede = await uno<{ zona_iana: string }>(c, 'SELECT zona_iana FROM sede WHERE id = $1', [p.sede_id]);
  const zona = sede!.zona_iana;
  const hoy = fechaSede(ahora, zona);
  const desde = p.vigente_desde > hoy ? p.vigente_desde : hoy;
  const hasta = sumarDias(hoy, await par(c, 'PAR-03'));
  // Los turnos libres futuros de la plantilla se rehacen; los Retenidos, Ocupados o Bloqueados no se tocan.
  await c.query(`DELETE FROM turno WHERE plantilla_id = $1 AND estado = 'Libre' AND inicio > $2`, [p.id, ahora]);
  // HU-3.4: la plantilla anterior sigue generando los días previos a la nueva vigencia
  const previos =
    p.anterior && p.anterior.vigente_desde < p.vigente_desde
      ? generarTurnos(p.anterior.franjas, p.anterior.duracion, p.anterior.vigente_desde > hoy ? p.anterior.vigente_desde : hoy, sumarDias(p.vigente_desde, -1), zona)
      : [];
  const turnos = [...previos, ...generarTurnos(p.franjas, p.duracion, desde, hasta, zona)].filter((t) => t.inicio.getTime() > ahora.getTime());
  if (!turnos.length) return 0;
  const r = await c.query(
    `INSERT INTO turno (id, medico_id, sede_id, especialidad_id, plantilla_id, inicio, fin)
     SELECT x.id, $1, $2, $3, $4, x.inicio, x.fin
     FROM unnest($5::uuid[], $6::timestamptz[], $7::timestamptz[]) AS x(id, inicio, fin)
     WHERE NOT EXISTS (SELECT 1 FROM turno t WHERE t.medico_id = $1 AND tstzrange(t.inicio, t.fin) && tstzrange(x.inicio, x.fin))`,
    [p.medico_id, p.sede_id, p.especialidad_id, p.id, turnos.map(() => uuid7()), turnos.map((t) => t.inicio), turnos.map((t) => t.fin)],
  );
  // Los turnos nuevos que caen en un bloqueo activo nacen Bloqueados (HU-3.2)
  if (await uno(c, "SELECT to_regclass('public.bloqueo') AS t").then((x) => x?.t)) {
    await c.query(
      `UPDATE turno t SET estado = 'Bloqueado' WHERE t.plantilla_id = $1 AND t.estado = 'Libre'
         AND EXISTS (SELECT 1 FROM bloqueo b WHERE b.medico_id = t.medico_id AND b.eliminado_en IS NULL AND (b.sede_id IS NULL OR b.sede_id = t.sede_id) AND b.inicio < t.fin AND b.fin > t.inicio)`,
      [p.id],
    );
  }
  await encolar(c, 'busqueda.invalidar', { sedeId: p.sede_id, especialidadId: p.especialidad_id });
  return r.rowCount ?? 0;
}

registrarManejador('busqueda.invalidar', async () => {
  // La caché de búsqueda (incremento 2) se invalida por evento; en el incremento 1 no hay caché.
});

/** Proceso diario 00:10: mantiene el horizonte PAR-03 de todas las plantillas (sección 9). */
registrarManejador('turnos.horizonte', async (_p, ctx) => {
  const plantillas = await q<Plantilla>(pool, 'SELECT * FROM plantilla_horario');
  for (const p of plantillas) await tx((c) => generarParaPlantilla(c, p));
  const siguiente = instanteSede(sumarDias(fechaSede(ctx.ejecutarEn, 'America/Bogota'), 1), '00:10:00', 'America/Bogota');
  await encolar(pool, 'turnos.horizonte', {}, { ejecutarEn: siguiente, claveUnica: `turnos.horizonte:${siguiente.toISOString()}` });
});

@Controller('agenda')
export class AgendaController {
  @Get(':medicoId/plantillas')
  async plantillas(@Param('medicoId') medicoId: string, @Req() req: Request) {
    const s = await exigirRol(req, ['medico', 'admin_sede', 'admin_general'], 'Consulta de horario', 'medico', medicoId);
    if (!esUuid(medicoId)) return denegar(s, 'Consulta de horario', 'medico', medicoId);
    const filas = await q<Plantilla & { sede: string; especialidad: string }>(
      pool,
      `SELECT p.*, s.nombre AS sede, e.nombre AS especialidad FROM plantilla_horario p
       JOIN sede s ON s.id = p.sede_id JOIN especialidad e ON e.id = p.especialidad_id WHERE p.medico_id = $1`,
      [medicoId],
    );
    const visibles = [];
    for (const f of filas) if (await puedeEditar(s, medicoId, f.sede_id)) visibles.push(f);
    if (!visibles.length && !(await puedeEditar(s, medicoId, s.sedes[0]))) return denegar(s, 'Consulta de horario', 'medico', medicoId);
    return visibles;
  }

  /** Guardar la plantilla semanal de una combinación médico-sede-especialidad. */
  @Put(':medicoId/plantilla')
  async guardar(
    @Param('medicoId') medicoId: string,
    @Body()
    b: {
      sedeId?: string;
      especialidadId?: string;
      duracion?: number;
      vigenteDesde?: string;
      franjas?: FranjaPlantilla[];
      version?: number;
      fueraDeHorario?: 'mantener' | 'bloquear';
    },
    @Req() req: Request,
  ) {
    const s = await exigirRol(req, ['medico', 'admin_sede', 'admin_general'], 'Cambio de horario', 'medico', medicoId);
    if (!esUuid(medicoId) || !(await puedeEditar(s, medicoId, b?.sedeId))) return denegar(s, 'Cambio de horario', 'medico', medicoId);
    const medico = await uno<{ id: string; nombre: string }>(pool, 'SELECT id, nombre FROM medico WHERE id = $1 AND activo', [medicoId]);
    if (!medico) return denegar(s, 'Cambio de horario', 'medico', medicoId);
    if (!esUuid(b?.sedeId) || !esUuid(b?.especialidadId)) throw err.dato('Selecciona la sede y la especialidad', 'COMBINACION');
    const comb = await uno(pool, 'SELECT 1 FROM medico_especialidad_sede WHERE medico_id = $1 AND especialidad_id = $2 AND sede_id = $3', [medicoId, b.especialidadId, b.sedeId]);
    if (!comb) throw err.dato('El médico no atiende esa especialidad en esa sede', 'COMBINACION');
    const duracion = Number(b.duracion);
    const franjas = Array.isArray(b.franjas) ? b.franjas.map((f) => ({ diaSemana: Number(f.diaSemana), inicio: String(f.inicio), fin: String(f.fin) })) : [];
    if (!franjas.length) throw err.dato('Agrega al menos un día con horario', 'FRANJAS');
    for (const f of franjas) {
      const e = validarFranja(f, duracion);
      if (e) throw err.dato(MENSAJES_FRANJA[e], e.toUpperCase());
    }
    for (let i = 0; i < franjas.length; i++)
      for (let j = i + 1; j < franjas.length; j++) {
        const x = cruce(franjas[i], franjas[j]);
        if (x) throw err.dato(`Los rangos del ${DIAS[franjas[i].diaSemana]} se cruzan (${x.inicio} a ${x.fin})`, 'CRUCE');
      }
    const ahora = reloj.now();
    const sede = await uno<{ nombre: string; zona_iana: string }>(pool, 'SELECT nombre, zona_iana FROM sede WHERE id = $1', [b.sedeId]);
    const hoy = fechaSede(ahora, sede!.zona_iana);
    const vigencia = fechaIsoValida(b.vigenteDesde) ? b.vigenteDesde! : hoy;

    // Cruce con otras plantillas del mismo médico, en cualquier sede (S-28)
    const otras = await q<Plantilla & { sede: string }>(
      pool,
      `SELECT p.*, s.nombre AS sede FROM plantilla_horario p JOIN sede s ON s.id = p.sede_id
       WHERE p.medico_id = $1 AND NOT (p.sede_id = $2 AND p.especialidad_id = $3)`,
      [medicoId, b.sedeId, b.especialidadId],
    );
    for (const o of otras)
      for (const fo of o.franjas)
        for (const f of franjas) {
          const x = cruce(f, fo);
          if (x) throw err.conflicto(`Este horario se cruza con ${o.sede} (${DIAS[f.diaSemana]} ${x.inicio} a ${x.fin})`, 'CRUCE');
        }

    // Publicación solo con tarifa vigente (MSG-14)
    const tarifa = await uno<{ valor: number }>(
      pool,
      'SELECT valor FROM tarifa WHERE especialidad_id = $1 AND sede_id = $2 AND vigente_desde <= $3 ORDER BY vigente_desde DESC LIMIT 1',
      [b.especialidadId, b.sedeId, vigencia],
    );
    if (!tarifa) {
      const esp = await uno<{ nombre: string }>(pool, 'SELECT nombre FROM especialidad WHERE id = $1', [b.especialidadId]);
      throw err.conflicto(msg('MSG-14', { especialidad: esp!.nombre, sede: sede!.nombre }), 'SIN_TARIFA');
    }

    // HU-3.4: citas Confirmadas desde la vigencia que quedan fuera del nuevo horario; el médico decide (AC-3.4-02)
    const futuras = await q<{ id: string; inicio: Date; fin: Date; turno_id: string }>(
      pool,
      `SELECT x.id, t.inicio, t.fin, t.id AS turno_id FROM cita x JOIN turno t ON t.id = x.turno_id
       WHERE x.estado = 'Confirmada' AND t.medico_id = $1 AND t.sede_id = $2 AND t.especialidad_id = $3 AND t.inicio >= $4 AND t.inicio > $5 ORDER BY t.inicio`,
      [medicoId, b.sedeId, b.especialidadId, instanteSede(vigencia, '00:00', sede!.zona_iana), ahora],
    );
    const fuera = futuras.filter((x) => {
      const dia = diaSemana(fechaSede(x.inicio, sede!.zona_iana));
      const ini = formatoHora(x.inicio, sede!.zona_iana);
      const fin = formatoHora(x.fin, sede!.zona_iana);
      return !franjas.some((f) => f.diaSemana === dia && f.inicio <= ini && fin <= f.fin && ini < fin);
    });
    const listaFuera = fuera.map((x) => `${formatoFecha(x.inicio, sede!.zona_iana)} ${formatoHora(x.inicio, sede!.zona_iana)}`);
    if (fuera.length && b.fueraDeHorario !== 'mantener' && b.fueraDeHorario !== 'bloquear') {
      throw err.conflicto(T.fueraDeHorario(listaFuera), 'FUERA_DE_HORARIO', { citas: listaFuera, opciones: ['Mantener como excepción', 'Bloquear y notificar al paciente'], ayuda: T.decideFueraDeHorario });
    }

    return tx(async (c) => {
      const existente = await uno<Plantilla>(
        c,
        'SELECT * FROM plantilla_horario WHERE medico_id = $1 AND sede_id = $2 AND especialidad_id = $3 FOR UPDATE',
        [medicoId, b.sedeId, b.especialidadId],
      );
      let p: Plantilla;
      if (existente) {
        // Control optimista (S-29)
        if (b.version !== existente.version) {
          throw err.conflicto(T.agendaModificada, 'VERSION_VIEJA', { version: existente.version });
        }
        // La plantilla vigente pasa a ser la anterior hasta el día previo a la nueva vigencia (AC-3.4-01)
        const anterior =
          vigencia > hoy && vigencia > existente.vigente_desde
            ? { duracion: existente.duracion, franjas: existente.franjas, vigente_desde: existente.vigente_desde }
            : null;
        await c.query(
          'UPDATE plantilla_horario SET duracion = $2, vigente_desde = $3, franjas = $4, version = version + 1, actualizado_en = $5, anterior = $6 WHERE id = $1',
          [existente.id, duracion, vigencia, JSON.stringify(franjas), ahora, anterior ? JSON.stringify(anterior) : null],
        );
        p = { ...existente, duracion, vigente_desde: vigencia, franjas, version: existente.version + 1, anterior };
      } else {
        p = { id: uuid7(), medico_id: medicoId, sede_id: b.sedeId!, especialidad_id: b.especialidadId!, duracion, vigente_desde: vigencia, franjas, version: 1 };
        await c.query(
          `INSERT INTO plantilla_horario (id, medico_id, sede_id, especialidad_id, duracion, vigente_desde, franjas, version, actualizado_en)
           VALUES ($1,$2,$3,$4,$5,$6,$7,1,$8)`,
          [p.id, medicoId, b.sedeId, b.especialidadId, duracion, vigencia, JSON.stringify(franjas), ahora],
        );
      }
      const generados = await generarParaPlantilla(c, p);
      // "Bloquear y notificar al paciente": bloqueo del turno de cada cita fuera del horario y flujo de HU-3.3
      if (fuera.length && b.fueraDeHorario === 'bloquear') {
        for (const x of fuera) {
          const bid = uuid7(ahora.getTime());
          await c.query('INSERT INTO bloqueo (id, medico_id, sede_id, inicio, fin, motivo, autor, creado_en) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [
            bid, medicoId, b.sedeId, x.inicio, x.fin, T.motivoCambioHorario, s.usuarioId, ahora,
          ]);
          const imp = await evaluarImpacto(c, { medicoId, sedeId: b.sedeId, inicio: x.inicio, fin: x.fin }, ahora, 'bloqueo');
          await aplicarImpacto(c, imp, ahora, { origen: 'cambio de horario', referencia: bid });
        }
      }
      await auditar(actor(s), {
        accion: 'Cambio de horario',
        entidad: 'plantilla_horario',
        entidadId: p.id,
        sedeId: p.sede_id,
        antes: existente ? { duracion: existente.duracion, franjas: existente.franjas, version: existente.version } : null,
        despues: { duracion, franjas, vigencia, version: p.version, citasFueraDeHorario: listaFuera, decision: fuera.length ? b.fueraDeHorario : null },
        resultado: RESULTADO.exito,
      }, c);
      const porFranja = iniciosDeFranja(franjas[0], duracion);
      const detalle =
        porFranja.length === 1
          ? `Se generará 1 turno (${porFranja[0]})`
          : `Se generarán ${porFranja.length} turnos (${porFranja[0]} a ${porFranja[porFranja.length - 1]})`;
      return { mensaje: `${T.horarioGuardado}. ${detalle}`, version: p.version, plantillaId: p.id, turnosGenerados: generados, tarifa: formatoCOP(tarifa.valor) };
    });
  }

  /** Turnos generados de un médico (para la consola y la verificación de TC-3.1-01). */
  @Get(':medicoId/turnos')
  async turnos(@Param('medicoId') medicoId: string, @Query('desde') desde: string, @Query('hasta') hasta: string, @Req() req: Request) {
    const s = await exigirRol(req, ['medico', 'recepcionista', 'admin_sede', 'admin_general'], 'Consulta de turnos', 'medico', medicoId);
    if (!esUuid(medicoId)) return denegar(s, 'Consulta de turnos', 'medico', medicoId);
    if (s.rol === 'medico' && s.medicoId !== medicoId) return denegar(s, 'Consulta de turnos', 'medico', medicoId);
    const d = fechaIsoValida(desde) ? instanteSede(desde, '00:00') : reloj.now();
    const h = fechaIsoValida(hasta) ? instanteSede(sumarDias(hasta, 1), '00:00') : new Date(d.getTime() + 7 * 86400_000);
    const filas = await q<{ id: string; inicio: Date; fin: Date; estado: string; sede: string; sede_id: string; zona: string }>(
      pool,
      `SELECT t.id, t.inicio, t.fin, t.estado, s.nombre AS sede, s.id AS sede_id, s.zona_iana AS zona FROM turno t JOIN sede s ON s.id = t.sede_id
       WHERE t.medico_id = $1 AND t.inicio >= $2 AND t.inicio < $3 ORDER BY t.inicio`,
      [medicoId, d, h],
    );
    const visibles = s.rol === 'admin_general' || s.rol === 'medico' ? filas : filas.filter((f) => s.sedes.includes(f.sede_id));
    return visibles.map((f) => ({ id: f.id, fecha: formatoFecha(f.inicio, f.zona), hora: formatoHora(f.inicio, f.zona), inicio: f.inicio, estado: f.estado, sede: f.sede }));
  }

  /** Agenda del día por rol (base de HU-3.5): sin datos de tarjeta. */
  @Get('dia')
  async dia(@Req() req: Request) {
    const s = await exigirRol(req, ['medico', 'recepcionista', 'admin_sede', 'admin_general'], 'Consulta de agenda del día');
    const ahora = reloj.now();
    const hoy = fechaSede(ahora, 'America/Bogota');
    const ini = instanteSede(hoy, '00:00');
    const fin = instanteSede(sumarDias(hoy, 1), '00:00');
    const filas = await q<{ id: string; inicio: Date; estado: string; medico: string; medico_id: string; sede: string; sede_id: string }>(
      pool,
      `SELECT t.id, t.inicio, t.estado, m.nombre AS medico, m.id AS medico_id, s.nombre AS sede, s.id AS sede_id
       FROM turno t JOIN medico m ON m.id = t.medico_id JOIN sede s ON s.id = t.sede_id
       WHERE t.inicio >= $1 AND t.inicio < $2 ORDER BY t.inicio`,
      [ini, fin],
    );
    const visibles = filas.filter((f) =>
      s.rol === 'admin_general' ? true : s.rol === 'medico' ? f.medico_id === s.medicoId : s.sedes.includes(f.sede_id),
    );
    return { fecha: formatoFecha(ahora), turnos: visibles.map((f) => ({ id: f.id, hora: formatoHora(f.inicio), estado: f.estado, medico: f.medico, sede: f.sede })) };
  }
}
