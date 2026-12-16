/**
 * HU-2.2 Tarifas · HU-2.4 Festivos y cierres · HU-3.2 Bloqueos (RF-007, RF-012, RF-014, RF-015, RF-016, S-07, S-30, S-52, S-54, S-73, S-89).
 * Mientras la gestión de citas afectadas (HU-3.3) no esté activa, un cierre, festivo o bloqueo que afecte
 * citas Confirmadas o turnos Retenidos se rechaza con el conteo (S-89).
 */
import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { fechaIsoValida, fechaSede, instanteSede, sumarDias } from '@medireserva/dominio';
import { formatoCOP, msg, RESULTADO, T } from '@medireserva/mensajes';
import { Db, pool, q, tx, uno } from '../infra/db';
import { reloj } from '../infra/reloj';
import { err } from '../infra/errores';
import { auditar } from '../infra/auditoria';
import { actor, denegar, exigirRol, SesionActiva } from '../infra/sesion';
import { esUuid, uuid7 } from '../infra/util';
import { encolar } from '../infra/trabajos';
import { aplicarImpacto, evaluarImpacto, Impacto } from './afectadas';

/** HU-3.3 activa: sin confirmación se devuelve el impacto para que el autor decida (AC-3.3-01). */
function exigirConfirmacion(imp: Impacto, confirmar: unknown) {
  if (imp.requiereConfirmar && confirmar !== true) {
    throw err.conflicto(imp.avisos.join('. '), 'CONFIRMAR_IMPACTO', {
      avisos: imp.avisos,
      afectadas: imp.reprogramar.length + imp.inmediatas.length,
      inmediatas: imp.inmediatas.length,
      iniciadas: imp.iniciadas.length,
      retenidas: imp.retenidas.length,
    });
  }
}
const resumenImpacto = (imp: Impacto) => ({
  avisos: imp.avisos,
  afectadas: imp.reprogramar.length,
  canceladas: imp.inmediatas.length,
  iniciadas: imp.iniciadas.length,
});

const ZONA = 'America/Bogota';

async function gestionAfectadasActiva(db: Db): Promise<boolean> {
  const r = await uno<{ activa: boolean }>(db, `SELECT activa FROM bandera_funcionalidad WHERE nombre = 'gestion_citas_afectadas'`);
  return !!r?.activa;
}

/** Citas Confirmadas o en Reprogramación requerida y turnos Retenidos (con pago en vuelo o no) en el rango. */
async function afectadas(db: Db, f: { sedeId?: string | null; medicoId?: string | null; inicio: Date; fin: Date }, ahora: Date): Promise<number> {
  const r = await uno<{ n: number }>(
    db,
    `SELECT count(*)::int AS n FROM turno t
     WHERE ($1::uuid IS NULL OR t.sede_id = $1) AND ($2::uuid IS NULL OR t.medico_id = $2)
       AND t.inicio < $4 AND t.fin > $3 AND t.inicio > $5
       AND (t.estado = 'Retenido' OR EXISTS (SELECT 1 FROM cita c WHERE c.turno_id = t.id AND c.estado IN ('Confirmada','Reprogramación requerida')))`,
    [f.sedeId ?? null, f.medicoId ?? null, f.inicio, f.fin, ahora],
  );
  return r?.n ?? 0;
}

/** Rango desde el cuerpo: {fecha} (día completo) o {inicio, fin} en hora de la sede ("2026-12-18T14:00"). */
function rango(b: { fecha?: string; inicio?: string; fin?: string }, zona = ZONA): { inicio: Date; fin: Date } {
  if (fechaIsoValida(b?.fecha)) return { inicio: instanteSede(b.fecha!, '00:00', zona), fin: instanteSede(sumarDias(b.fecha!, 1), '00:00', zona) };
  const re = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})$/;
  const a = re.exec(String(b?.inicio ?? ''));
  const z = re.exec(String(b?.fin ?? ''));
  if (!a || !z || !fechaIsoValida(a[1]) || !fechaIsoValida(z[1])) throw err.dato('Indica la fecha y la hora de inicio y de fin', 'RANGO');
  const inicio = instanteSede(a[1], a[2], zona);
  const fin = instanteSede(z[1], z[2], zona);
  if (fin.getTime() <= inicio.getTime()) throw err.dato(T.finPosterior, 'RANGO');
  return { inicio, fin };
}

/** Parseo del valor de una tarifa: "85000,50" es decimal, "-5000" es negativo (HU-2.2). */
export function validarValorTarifa(v: unknown): number {
  let texto = typeof v === 'number' ? String(v) : String(v ?? '').trim();
  if (texto.includes(',')) texto = texto.replace(/\./g, '').replace(',', '.');
  const n = Number(texto);
  if (texto === '' || !Number.isFinite(n)) throw err.dato(T.tarifaEntera, 'TARIFA');
  if (n <= 0) throw err.dato(T.tarifaMayorCero, 'TARIFA');
  if (!Number.isInteger(n)) throw err.dato(T.tarifaEntera, 'TARIFA');
  return n;
}

@Controller()
export class CalendarioController {
  // ------------------------------------------------------------ Tarifas (HU-2.2)
  @Get('tarifas')
  async tarifas(@Req() req: Request) {
    await exigirRol(req, ['admin_sede', 'admin_general'], 'Consulta de tarifas');
    const filas = await q(
      pool,
      `SELECT t.id, t.valor, t.vigente_desde, e.nombre AS especialidad, s.nombre AS sede, t.especialidad_id, t.sede_id
       FROM tarifa t JOIN especialidad e ON e.id = t.especialidad_id JOIN sede s ON s.id = t.sede_id ORDER BY e.nombre, s.nombre, t.vigente_desde`,
    );
    return filas.map((f: any) => ({ ...f, valorTexto: formatoCOP(f.valor) }));
  }

  @Post('tarifas')
  @HttpCode(200)
  async guardarTarifa(@Body() b: { especialidadId?: string; sedeId?: string; valor?: unknown; vigenteDesde?: string }, @Req() req: Request) {
    const s = await exigirRol(req, ['admin_general'], 'Cambio de tarifa', 'tarifa');
    if (!esUuid(b?.especialidadId) || !esUuid(b?.sedeId)) throw err.dato('Selecciona la especialidad y la sede', 'COMBINACION');
    const valor = validarValorTarifa(b.valor);
    const hoy = fechaSede(reloj.now(), ZONA);
    if (!fechaIsoValida(b.vigenteDesde) || b.vigenteDesde! <= hoy) throw err.dato(msg('MSG-13'), 'VIGENCIA');
    return tx(async (c) => {
      const previa = await uno(c, 'SELECT valor FROM tarifa WHERE especialidad_id = $1 AND sede_id = $2 AND vigente_desde = $3', [b.especialidadId, b.sedeId, b.vigenteDesde]);
      await c.query(
        `INSERT INTO tarifa (id, especialidad_id, sede_id, valor, vigente_desde) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (especialidad_id, sede_id, vigente_desde) DO UPDATE SET valor = EXCLUDED.valor`,
        [uuid7(), b.especialidadId, b.sedeId, valor, b.vigenteDesde],
      );
      await auditar(actor(s), { accion: 'Cambio de tarifa', entidad: 'tarifa', sedeId: b.sedeId, antes: previa ?? null, despues: { valor, vigenteDesde: b.vigenteDesde }, resultado: RESULTADO.exito }, c);
      return { mensaje: T.tarifaGuardada, valor, valorTexto: formatoCOP(valor) };
    });
  }

  // ------------------------------------------------------------ Festivos y cierres (HU-2.4)
  @Get('calendario')
  async calendario(@Query('sedeId') sedeId: string, @Req() req: Request) {
    await exigirRol(req, ['medico', 'recepcionista', 'admin_sede', 'admin_general'], 'Consulta de calendario');
    const festivos = await q(pool, 'SELECT fecha, nombre FROM festivo ORDER BY fecha');
    const cierres = await q(
      pool,
      `SELECT c.id, c.sede_id, s.nombre AS sede, c.inicio, c.fin, c.motivo FROM cierre_sede c JOIN sede s ON s.id = c.sede_id
       WHERE c.eliminado_en IS NULL AND ($1::uuid IS NULL OR c.sede_id = $1) ORDER BY c.inicio`,
      [esUuid(sedeId) ? sedeId : null],
    );
    return { festivos, cierres };
  }

  @Post('festivos')
  @HttpCode(200)
  async festivo(@Body() b: { fecha?: string; nombre?: string; confirmar?: boolean }, @Req() req: Request) {
    const s = await exigirRol(req, ['admin_general'], 'Registro de festivo', 'festivo', b?.fecha);
    if (!fechaIsoValida(b?.fecha)) throw err.dato('Indica una fecha válida', 'FECHA');
    const nombre = String(b.nombre ?? 'Festivo nacional').trim().slice(0, 80) || 'Festivo nacional';
    return tx(async (c) => {
      const ahora = reloj.now();
      const r = rango({ fecha: b.fecha });
      const gestion = await gestionAfectadasActiva(c);
      const n = gestion ? 0 : await afectadas(c, { inicio: r.inicio, fin: r.fin }, ahora);
      if (n) {
        await auditar(actor(s), { accion: 'Registro de festivo', entidad: 'festivo', entidadId: null, detalle: { fecha: b.fecha, afectadas: n }, resultado: RESULTADO.rechazado }, c);
        throw err.conflicto(T.cierreAfecta(n), 'AFECTA_CITAS', { afectadas: n });
      }
      const imp = gestion ? await evaluarImpacto(c, { inicio: r.inicio, fin: r.fin }, ahora, 'festivo') : undefined;
      if (imp) exigirConfirmacion(imp, b.confirmar);
      await c.query('INSERT INTO festivo (fecha, nombre) VALUES ($1,$2) ON CONFLICT (fecha) DO UPDATE SET nombre = EXCLUDED.nombre', [b.fecha, nombre]);
      await encolar(c, 'busqueda.invalidar', {});
      if (imp) await aplicarImpacto(c, imp, ahora, { origen: 'festivo', referencia: `festivo:${b.fecha}` });
      await auditar(actor(s), { accion: 'Registro de festivo', entidad: 'festivo', detalle: { fecha: b.fecha, nombre, ...(imp ? resumenImpacto(imp) : {}) }, resultado: RESULTADO.exito }, c);
      return { mensaje: T.festivoGuardado, ...(imp ? resumenImpacto(imp) : {}) };
    });
  }

  @Post('cierres')
  @HttpCode(200)
  async cierre(@Body() b: { sedeId?: string; fecha?: string; inicio?: string; fin?: string; motivo?: string; confirmar?: boolean }, @Req() req: Request) {
    const s = await exigirRol(req, ['admin_sede', 'admin_general'], 'Registro de cierre de sede', 'sede', b?.sedeId);
    if (!esUuid(b?.sedeId)) throw err.dato('Selecciona la sede', 'SEDE');
    if (s.rol === 'admin_sede' && !s.sedes.includes(b.sedeId!)) return denegar(s, 'Registro de cierre de sede', 'sede', b.sedeId);
    const sede = await uno<{ zona_iana: string }>(pool, 'SELECT zona_iana FROM sede WHERE id = $1', [b.sedeId]);
    if (!sede) return denegar(s, 'Registro de cierre de sede', 'sede', b.sedeId);
    const r = rango(b, sede.zona_iana);
    const motivo = String(b.motivo ?? 'Cierre de sede').trim().slice(0, 200) || 'Cierre de sede';
    return tx(async (c) => {
      const ahora = reloj.now();
      const gestion = await gestionAfectadasActiva(c);
      const n = gestion ? 0 : await afectadas(c, { sedeId: b.sedeId, inicio: r.inicio, fin: r.fin }, ahora);
      const imp = gestion ? await evaluarImpacto(c, { sedeId: b.sedeId, inicio: r.inicio, fin: r.fin }, ahora, 'cierre') : undefined;
      if (imp) exigirConfirmacion(imp, b.confirmar);
      if (n) {
        await auditar(actor(s), { accion: 'Registro de cierre de sede', entidad: 'sede', entidadId: b.sedeId, sedeId: b.sedeId, detalle: { afectadas: n }, resultado: RESULTADO.rechazado }, c);
        throw err.conflicto(T.cierreAfecta(n), 'AFECTA_CITAS', { afectadas: n });
      }
      const id = uuid7(ahora.getTime());
      await c.query('INSERT INTO cierre_sede (id, sede_id, inicio, fin, motivo, autor, creado_en) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, b.sedeId, r.inicio, r.fin, motivo, s.usuarioId, ahora]);
      await encolar(c, 'busqueda.invalidar', {});
      if (imp) await aplicarImpacto(c, imp, ahora, { origen: 'cierre de sede', referencia: id });
      await auditar(actor(s), { accion: 'Registro de cierre de sede', entidad: 'cierre_sede', entidadId: id, sedeId: b.sedeId, despues: { inicio: r.inicio, fin: r.fin, ...(imp ? resumenImpacto(imp) : {}) }, resultado: RESULTADO.exito }, c);
      return { id, mensaje: T.cierreGuardado, ...(imp ? resumenImpacto(imp) : {}) };
    });
  }

  // ------------------------------------------------------------ Bloqueos (HU-3.2)
  @Get('bloqueos')
  async bloqueos(@Query('medicoId') medicoId: string, @Req() req: Request) {
    const s = await exigirRol(req, ['medico', 'recepcionista', 'admin_sede', 'admin_general'], 'Consulta de bloqueos');
    const m = s.rol === 'medico' ? s.medicoId : esUuid(medicoId) ? medicoId : null;
    const filas = await q(
      pool,
      `SELECT b.id, b.medico_id, md.nombre AS medico, b.sede_id, b.inicio, b.fin, b.motivo FROM bloqueo b JOIN medico md ON md.id = b.medico_id
       WHERE b.eliminado_en IS NULL AND b.origen = 'bloqueo' AND ($1::uuid IS NULL OR b.medico_id = $1) ORDER BY b.inicio`,
      [m],
    );
    return filas.filter((f: any) => s.rol === 'admin_general' || s.rol === 'medico' || !f.sede_id || s.sedes.includes(f.sede_id));
  }

  @Post('bloqueos')
  @HttpCode(200)
  async bloquear(@Body() b: { medicoId?: string; sedeId?: string; fecha?: string; inicio?: string; fin?: string; motivo?: string; confirmar?: boolean }, @Req() req: Request) {
    const s = await exigirRol(req, ['medico', 'recepcionista', 'admin_sede', 'admin_general'], 'Bloqueo de agenda', 'medico', b?.medicoId);
    const medicoId = s.rol === 'medico' ? s.medicoId : b?.medicoId;
    if (!esUuid(medicoId)) throw err.dato('Selecciona el médico', 'MEDICO');
    if (s.rol === 'medico' && b?.medicoId && b.medicoId !== s.medicoId) return denegar(s, 'Bloqueo de agenda', 'medico', b.medicoId);
    const sedeId = esUuid(b?.sedeId) ? b.sedeId : null;
    await alcance(s, medicoId, sedeId, 'Bloqueo de agenda');
    const motivo = typeof b?.motivo === 'string' ? b.motivo.trim() : '';
    if (!motivo) throw err.dato(T.motivoObligatorio, 'MOTIVO');
    if ([...motivo].length > 200) throw err.dato(T.motivoLargo, 'MOTIVO');
    const r = rango(b);
    return tx(async (c) => {
      const ahora = reloj.now();
      const gestion = await gestionAfectadasActiva(c);
      const n = gestion ? 0 : await afectadas(c, { medicoId, sedeId, inicio: r.inicio, fin: r.fin }, ahora);
      const imp = gestion ? await evaluarImpacto(c, { medicoId, sedeId, inicio: r.inicio, fin: r.fin }, ahora, 'bloqueo') : undefined;
      if (imp) exigirConfirmacion(imp, b.confirmar);
      if (n) {
        await auditar(actor(s), { accion: 'Bloqueo de agenda', entidad: 'medico', entidadId: medicoId, sedeId, detalle: { afectadas: n }, resultado: RESULTADO.rechazado }, c);
        throw err.conflicto(T.bloqueoAfecta(n), 'AFECTA_CITAS', { afectadas: n });
      }
      const id = uuid7(ahora.getTime());
      await c.query('INSERT INTO bloqueo (id, medico_id, sede_id, inicio, fin, motivo, autor, creado_en) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, medicoId, sedeId, r.inicio, r.fin, motivo, s.usuarioId, ahora]);
      const u = await c.query(
        `UPDATE turno SET estado = 'Bloqueado', version = version + 1
         WHERE medico_id = $1 AND ($2::uuid IS NULL OR sede_id = $2) AND estado = 'Libre' AND inicio < $4 AND fin > $3`,
        [medicoId, sedeId, r.inicio, r.fin],
      );
      if (imp) await aplicarImpacto(c, imp, ahora, { origen: 'bloqueo de agenda', referencia: id });
      await encolar(c, 'busqueda.invalidar', {});
      await auditar(actor(s), { accion: 'Bloqueo de agenda', entidad: 'bloqueo', entidadId: id, sedeId, despues: { inicio: r.inicio, fin: r.fin, turnos: u.rowCount, motivo, ...(imp ? resumenImpacto(imp) : {}) }, resultado: RESULTADO.exito }, c);
      return { id, mensaje: T.bloqueoGuardado, turnosBloqueados: u.rowCount, motivo, ...(imp ? resumenImpacto(imp) : {}) };
    });
  }

  @Delete('bloqueos/:id')
  @HttpCode(200)
  async desbloquear(@Param('id') id: string, @Req() req: Request) {
    const s = await exigirRol(req, ['medico', 'recepcionista', 'admin_sede', 'admin_general'], 'Eliminación de bloqueo', 'bloqueo', id);
    const bq = esUuid(id) ? await uno<{ id: string; medico_id: string; sede_id: string | null; inicio: Date; fin: Date }>(pool, 'SELECT * FROM bloqueo WHERE id = $1 AND eliminado_en IS NULL', [id]) : undefined;
    if (!bq) return denegar(s, 'Eliminación de bloqueo', 'bloqueo', id);
    if (s.rol === 'medico' && s.medicoId !== bq.medico_id) return denegar(s, 'Eliminación de bloqueo', 'bloqueo', id);
    await alcance(s, bq.medico_id, bq.sede_id, 'Eliminación de bloqueo');
    return tx(async (c) => {
      const ahora = reloj.now();
      await c.query('UPDATE bloqueo SET eliminado_en = $2, eliminado_por = $3 WHERE id = $1', [id, ahora, s.usuarioId]);
      // Los turnos vuelven a Libre si ningún otro bloqueo activo los cubre (las citas canceladas no se restauran)
      const u = await c.query(
        `UPDATE turno t SET estado = 'Libre', version = version + 1
         WHERE t.medico_id = $1 AND ($2::uuid IS NULL OR t.sede_id = $2) AND t.estado = 'Bloqueado' AND t.inicio < $4 AND t.fin > $3
           AND NOT EXISTS (SELECT 1 FROM bloqueo o WHERE o.medico_id = t.medico_id AND o.eliminado_en IS NULL AND (o.sede_id IS NULL OR o.sede_id = t.sede_id) AND o.inicio < t.fin AND o.fin > t.inicio)`,
        [bq.medico_id, bq.sede_id, bq.inicio, bq.fin],
      );
      await encolar(c, 'busqueda.invalidar', {});
      await auditar(actor(s), { accion: 'Eliminación de bloqueo', entidad: 'bloqueo', entidadId: id, sedeId: bq.sede_id, despues: { turnosLiberados: u.rowCount }, resultado: RESULTADO.exito }, c);
      return { mensaje: T.bloqueoEliminado, turnosLiberados: u.rowCount };
    });
  }
}

/** Alcance por rol: recepcionista y Admin. de sede solo en sus sedes; el médico debe atender en esa sede. */
async function alcance(s: SesionActiva, medicoId: string, sedeId: string | null, accion: string) {
  if (s.rol === 'admin_general' || s.rol === 'medico') return;
  if (!sedeId || !s.sedes.includes(sedeId)) return denegar(s, accion, 'sede', sedeId);
  const atiende = await uno(pool, 'SELECT 1 FROM medico_especialidad_sede WHERE medico_id = $1 AND sede_id = $2', [medicoId, sedeId]);
  if (!atiende) return denegar(s, accion, 'medico', medicoId);
}
