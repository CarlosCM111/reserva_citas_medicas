/**
 * HU-4.1 Buscar turnos disponibles (RF-001, RF-015, RNF-002, RNF-010, RNF-012, S-40, S-41, S-50, S-52, S-53, S-79, S-81, S-87).
 * Cada búsqueda crea una foto con cursor válido por PAR-34 (congelado al emitirlo); las páginas siguientes
 * salen de esa foto. La disponibilidad se revalida al retener.
 */
import { Controller, Get, HttpException, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { fechaIsoValida, fechaSede, instanteSede, sumarDias } from '@medireserva/dominio';
import { formatoFecha, formatoHora, msg, T } from '@medireserva/mensajes';
import { pool, q, uno } from '../infra/db';
import { reloj } from '../infra/reloj';
import { err } from '../infra/errores';
import { parametrosVigentes } from '../infra/parametros';
import { redis, superaLimitePorMinuto } from '../infra/redis';
import { ipDe, sesion } from '../infra/sesion';
import { esUuid, uuid7 } from '../infra/util';
import { ipDeSede } from '../catalogo/ips';
import { ciudadZona } from './nucleo';
import { esQa } from '../config';

const ZONA = 'America/Bogota';
const intercalacion = new Intl.Collator('es', { sensitivity: 'base' });

/** Texto para comparar sin tildes, mayúsculas ni espacios extremos. */
export function normalizar(s: string): string {
  return s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();
}

/** "Dr. Andrés Núñez" -> { apellido: "Núñez", nombre: "Andrés" } (sin el título). */
function partesNombre(nombre: string) {
  const palabras = nombre.replace(/^(Dra?\.)\s+/i, '').trim().split(/\s+/);
  return { apellido: palabras[palabras.length - 1] ?? '', nombre: palabras.slice(0, -1).join(' ') };
}

interface TurnoLibre {
  id: string;
  inicio: Date;
  fin: Date;
  medico_id: string;
  medico: string;
  sede_id: string;
  sede: string;
  zona: string;
}

interface Entrada {
  clave: string;
  medicoId: string;
  medico: string;
  sedeId: string;
  sede: string;
  etiqueta: string;
  zona: string;
  dias: { fecha: string; texto: string; turnos: { id: string; hora: string; inicio: string }[] }[];
}

interface Foto {
  vence: number;
  entradas: Entrada[];
  aviso: string | null;
  notas: string[];
  desde: string;
  hasta: string;
  /** Texto del rango aplicado, con la aclaración de las fechas que se completaron solas. */
  rango?: string;
}

function textoFecha(iso: string) {
  const [a, m, d] = iso.split('-');
  return `${d}/${m}/${a}`;
}

async function consultarLibres(f: { especialidadId: string; sedeId?: string; desde: Date; hasta: Date }): Promise<TurnoLibre[]> {
  return q<TurnoLibre>(
    pool,
    `SELECT t.id, t.inicio, t.fin, t.medico_id, m.nombre AS medico, t.sede_id, s.nombre AS sede, s.zona_iana AS zona
     FROM turno t JOIN medico m ON m.id = t.medico_id AND m.activo JOIN sede s ON s.id = t.sede_id AND s.activa
     JOIN especialidad e ON e.id = t.especialidad_id AND e.activa
     WHERE t.especialidad_id = $1 AND ($2::uuid IS NULL OR t.sede_id = $2) AND t.estado = 'Libre'
       AND t.inicio >= $3 AND t.inicio < $4
       AND NOT EXISTS (SELECT 1 FROM festivo fe WHERE fe.fecha = (t.inicio AT TIME ZONE s.zona_iana)::date)
       AND NOT EXISTS (SELECT 1 FROM cierre_sede ci WHERE ci.sede_id = t.sede_id AND ci.eliminado_en IS NULL AND ci.inicio < t.fin AND ci.fin > t.inicio)
     ORDER BY t.inicio`,
    [f.especialidadId, f.sedeId ?? null, f.desde, f.hasta],
  );
}

function agrupar(turnos: TurnoLibre[]): Entrada[] {
  const mapa = new Map<string, Entrada & { primero: number }>();
  for (const t of turnos) {
    const clave = `${t.medico_id}:${t.sede_id}`;
    let e = mapa.get(clave);
    if (!e) {
      e = { clave, medicoId: t.medico_id, medico: t.medico, sedeId: t.sede_id, sede: t.sede, zona: t.zona, etiqueta: `${t.medico} · ${t.sede}`, dias: [], primero: t.inicio.getTime() };
      mapa.set(clave, e);
    }
    const fecha = fechaSede(t.inicio, t.zona);
    let d = e.dias.find((x) => x.fecha === fecha);
    if (!d) {
      d = { fecha, texto: textoFecha(fecha), turnos: [] };
      e.dias.push(d);
    }
    d.turnos.push({ id: t.id, hora: formatoHora(t.inicio, t.zona), inicio: t.inicio.toISOString() });
  }
  return [...mapa.values()]
    .sort((a, b) => {
      if (a.primero !== b.primero) return a.primero - b.primero;
      const pa = partesNombre(a.medico);
      const pb = partesNombre(b.medico);
      return intercalacion.compare(pa.apellido, pb.apellido) || intercalacion.compare(pa.nombre, pb.nombre) || a.medicoId.localeCompare(b.medicoId);
    })
    .map(({ primero: _p, ...e }) => e);
}

function pagina(foto: Foto, n: number, tam: number, id: string) {
  const total = Math.max(1, Math.ceil(foto.entradas.length / tam));
  const entradas = foto.entradas.slice((n - 1) * tam, n * tam).map((e) => ({
    clave: e.clave,
    medicoId: e.medicoId,
    medico: e.medico,
    sede: e.sede,
    sedeId: e.sedeId,
    etiqueta: e.etiqueta,
    zona: `Hora de ${ciudadZona(e.zona)}`,
    // Días con turnos; los del primer día vienen desplegados (EC-V3-06)
    dias: e.dias.map((d, i) => ({ fecha: d.fecha, texto: d.texto, cantidad: d.turnos.length, turnos: i === 0 ? d.turnos : undefined })),
  }));
  return {
    entradas,
    pagina: n,
    totalPaginas: total,
    totalEntradas: foto.entradas.length,
    cursor: id,
    siguiente: n < total ? `${id}.${n + 1}` : null,
    anterior: n > 1 ? `${id}.${n - 1}` : null,
    aviso: foto.aviso,
    notas: foto.notas,
    // Rango aplicado (con fechas vacías es hoy + PAR-02, S-03): la pantalla lo muestra
    rango: foto.rango ?? (foto.desde && foto.hasta ? `Turnos del ${textoFecha(foto.desde)} al ${textoFecha(foto.hasta)}` : null),
    zona: T.horaBogota,
    desde: foto.desde,
    hasta: foto.hasta,
  };
}

@Controller('busqueda')
export class BusquedaController {
  @Get()
  async buscar(
    @Query() qy: { especialidadId?: string; sedeId?: string; medico?: string; desde?: string; hasta?: string; cursor?: string },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const t0 = process.hrtime.bigint();
    if (esQa() && (await redis.get('qa:busqueda:caida'))) throw new HttpException('Servicio de disponibilidad no disponible', 503);
    const ahora = reloj.now();
    const { valores: p } = await parametrosVigentes(pool);
    // S-50, S-81: límites por IP de sede, por usuario con sesión o por IP pública
    const ip = ipDe(req);
    let usuario: string | null = null;
    try {
      usuario = (await sesion(req)).usuarioId;
    } catch {
      usuario = null;
    }
    const deSede = await ipDeSede(ip);
    const excedido = deSede
      ? await superaLimitePorMinuto(`busq:sede:${ip}`, p['PAR-35busquedas'] as number)
      : usuario
        ? await superaLimitePorMinuto(`busq:u:${usuario}`, p['PAR-28usuario'] as number)
        : await superaLimitePorMinuto(`busq:ip:${ip}`, p['PAR-28ip'] as number);
    if (excedido) throw err.limite(T.muchasBusquedas, 'LIMITE_BUSQUEDAS');

    const tam = p['PAR-26'] as number;
    // Página de una foto vigente
    if (qy.cursor) {
      const [id, n] = String(qy.cursor).split('.');
      const crudo = esUuid(id) ? await redis.get(`busq:foto:${id}`) : null;
      const foto = crudo ? (JSON.parse(crudo) as Foto) : null;
      if (foto && ahora.getTime() < foto.vence) {
        const num = Math.max(1, Math.min(Number(n) || 1, Math.ceil(foto.entradas.length / tam) || 1));
        return this.medir(res, t0, pagina(foto, num, tam, id));
      }
      if (!qy.especialidadId && foto) return this.medir(res, t0, { ...(await this.nueva(qy, ahora, p, tam)), aviso: T.resultadosActualizados });
      const r = await this.nueva(qy, ahora, p, tam);
      return this.medir(res, t0, { ...r, aviso: r.aviso ? `${T.resultadosActualizados}. ${r.aviso}` : T.resultadosActualizados, actualizados: true });
    }
    return this.medir(res, t0, await this.nueva(qy, ahora, p, tam));
  }

  /** Turnos de un día de una entrada (se cargan al abrir el día). */
  @Get('dia')
  async dia(@Query() qy: { cursor?: string; entrada?: string; fecha?: string }, @Res({ passthrough: true }) res: Response) {
    const t0 = process.hrtime.bigint();
    const [id] = String(qy.cursor ?? '').split('.');
    const crudo = esUuid(id) ? await redis.get(`busq:foto:${id}`) : null;
    if (!crudo) return this.medir(res, t0, { turnos: [], vencido: true });
    const foto = JSON.parse(crudo) as Foto;
    const e = foto.entradas.find((x) => x.clave === qy.entrada);
    const d = e?.dias.find((x) => x.fecha === qy.fecha);
    // Revalidación ligera: solo los que siguen Libres
    const ids = d?.turnos.map((x) => x.id) ?? [];
    const libres = new Set((await q<{ id: string }>(pool, `SELECT id FROM turno WHERE id = ANY($1) AND estado = 'Libre'`, [ids])).map((x) => x.id));
    return this.medir(res, t0, { turnos: (d?.turnos ?? []).filter((x) => libres.has(x.id)) });
  }

  private medir<T>(res: Response, t0: bigint, cuerpo: T): T {
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    res.setHeader('Server-Timing', `app;dur=${ms.toFixed(1)}`);
    return cuerpo;
  }

  private async nueva(qy: { especialidadId?: string; sedeId?: string; medico?: string; desde?: string; hasta?: string }, ahora: Date, p: Record<string, any>, tam: number) {
    if (!esUuid(qy.especialidadId)) throw err.dato(msg('MSG-16'), 'ESPECIALIDAD');
    const esp = await uno<{ nombre: string }>(pool, 'SELECT nombre FROM especialidad WHERE id = $1', [qy.especialidadId]);
    if (!esp) throw err.dato(msg('MSG-16'), 'ESPECIALIDAD');
    const sedeId = esUuid(qy.sedeId) ? qy.sedeId : undefined;
    const texto = typeof qy.medico === 'string' ? qy.medico.trim() : '';
    if (texto && normalizar(texto).length < 3) throw err.dato(T.minimoCaracteres, 'MEDICO_CORTO');

    const hoy = fechaSede(ahora, ZONA);
    const ultimo = sumarDias(hoy, p['PAR-03'] as number);
    const desde = fechaIsoValida(qy.desde) ? qy.desde! : hoy;
    let hasta = fechaIsoValida(qy.hasta) ? qy.hasta! : sumarDias(desde, (p['PAR-02'] as number) - 1);
    if (hasta < desde) throw err.dato(T.fechaFinalPosterior, 'RANGO');
    if (desde < hoy) throw err.dato(T.fechasDesdeHoy, 'RANGO');
    const dias = Math.round((Date.parse(hasta) - Date.parse(desde)) / 86400_000) + 1;
    if (dias > 31) throw err.dato(T.rangoMaximo, 'RANGO');
    if (desde > ultimo) throw err.dato(T.soloHasta(textoFecha(ultimo)), 'HORIZONTE');
    let aviso: string | null = null;
    // S-04: las fechas son opcionales; la que falte se completa (inicio = hoy, fin = inicio + PAR-02 días) y se dice en pantalla
    const conDesde = fechaIsoValida(qy.desde);
    const conHasta = fechaIsoValida(qy.hasta);
    const diasDefecto = p['PAR-02'] as number;
    const completado = conHasta ? (conDesde ? '' : ' (sin fecha inicial se busca desde hoy)') : !conDesde ? ` (sin fechas se muestran ${diasDefecto} días desde hoy)` : ` (sin fecha final se muestran ${diasDefecto} días)`;
    if (hasta > ultimo) {
      hasta = ultimo;
      aviso = T.recorteHorizonte(textoFecha(ultimo));
    }

    const minimo = new Date(ahora.getTime() + (p['PAR-04'] as number) * 60_000);
    const ini = instanteSede(desde, '00:00', ZONA);
    const fin = instanteSede(sumarDias(hasta, 1), '00:00', ZONA);
    const filtrarMedico = (ts: TurnoLibre[]) => (texto ? ts.filter((t) => normalizar(t.medico).includes(normalizar(texto))) : ts);
    const turnos = filtrarMedico(await consultarLibres({ especialidadId: qy.especialidadId!, sedeId, desde: new Date(Math.max(ini.getTime(), minimo.getTime())), hasta: fin }));
    const festivos = await q<{ fecha: string }>(pool, 'SELECT fecha FROM festivo WHERE fecha BETWEEN $1 AND $2 ORDER BY fecha', [desde, hasta]);
    const notas = festivos.map((f) => T.festivoCerrado(textoFecha(f.fecha)));

    const entradas = agrupar(turnos);
    const id = uuid7(ahora.getTime());
    const foto: Foto = { vence: ahora.getTime() + (p['PAR-34'] as number) * 60_000, entradas, aviso, notas, desde, hasta, rango: `Turnos del ${textoFecha(desde)} al ${textoFecha(hasta)}${completado}` };
    await redis.set(`busq:foto:${id}`, JSON.stringify(foto), 'EX', 3600);
    const r: Record<string, unknown> = pagina(foto, 1, tam, id);
    if (!entradas.length) {
      // S-53: próxima fecha con turnos dentro del horizonte, o ninguna en todo el horizonte
      const limite = instanteSede(sumarDias(ultimo, 1), '00:00', ZONA);
      const futuros = filtrarMedico(await consultarLibres({ especialidadId: qy.especialidadId!, sedeId, desde: new Date(Math.max(fin.getTime(), minimo.getTime())), hasta: limite }));
      if (futuros.length) {
        const t = futuros[0];
        r.vacio = { mensaje: T.proximoDisponible(formatoFecha(t.inicio, t.zona), formatoHora(t.inicio, t.zona)), fecha: fechaSede(t.inicio, t.zona) };
      } else {
        const antes = filtrarMedico(await consultarLibres({ especialidadId: qy.especialidadId!, sedeId, desde: minimo, hasta: ini }));
        r.vacio = antes.length
          ? { mensaje: T.proximoDisponible(formatoFecha(antes[0].inicio, antes[0].zona), formatoHora(antes[0].inicio, antes[0].zona)), fecha: fechaSede(antes[0].inicio, antes[0].zona) }
          : { mensaje: T.sinTurnosHorizonte(esp.nombre, p['PAR-03'] as number), fecha: null };
      }
    }
    return r;
  }
}
