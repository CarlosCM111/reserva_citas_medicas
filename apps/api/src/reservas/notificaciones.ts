/**
 * HU-8.2 Recordatorios · HU-8.3 Notificaciones de cambios (RF-005, RF-012, RNF-009, S-18, S-37, S-45, S-49, S-74, S-104).
 * Cada envío queda registrado en `notificacion` con canal, plantilla, hora y resultado.
 * Reintentos por canal a 1, 5 y 15 min (PAR-25); si fallan todos los canales de un evento de la clínica,
 * se alerta a la recepción de la sede para llamar al paciente.
 */
import { Controller, Get, Req } from '@nestjs/common';
import type { Request } from 'express';
import { enMantenimiento, fechaSede, instanteSede } from '@medireserva/dominio';
import { formatoFecha, formatoHora, T } from '@medireserva/mensajes';
import { Db, pool, q, tx, uno } from '../infra/db';
import { reloj } from '../infra/reloj';
import { parametrosVigentes } from '../infra/parametros';
import { exigirRol } from '../infra/sesion';
import { uuid7 } from '../infra/util';
import { encolar, registrarManejador } from '../infra/trabajos';
import { enlaceWeb, enviarCorreoDirecto, enviarWhatsappDirecto } from '../infra/notificador';

const ESPERAS_MIN = [1, 5, 15];

interface Destinatario {
  correo: string;
  nombres: string;
  apellidos: string;
  celular_e164: string | null;
  whatsapp_activo: boolean;
}

async function destinatario(db: Db, usuarioId: string) {
  return uno<Destinatario>(db, 'SELECT correo, nombres, apellidos, celular_e164, whatsapp_activo FROM usuario WHERE id = $1', [usuarioId]);
}

/**
 * Notifica un evento por todos los canales autorizados del paciente (correo siempre; WhatsApp si lo activó).
 * Devuelve el identificador del evento (agrupa los envíos de cada canal).
 */
export async function notificar(
  c: Db,
  d: { usuarioId: string; citaId?: string | null; evento: string; asunto: string; texto: string; deClinica?: boolean; sedeId?: string | null; momento?: Date },
): Promise<string | null> {
  const u = await destinatario(c, d.usuarioId);
  if (!u) return null;
  const momento = d.momento ?? reloj.now();
  const eventoId = uuid7(momento.getTime());
  const canales: { canal: 'correo' | 'whatsapp'; destino: string }[] = [{ canal: 'correo', destino: u.correo }];
  if (u.whatsapp_activo && u.celular_e164) canales.push({ canal: 'whatsapp', destino: u.celular_e164 });
  const texto = `Hola ${u.nombres.split(' ')[0]}:\n\n${d.texto}\n\nMis citas: ${enlaceWeb('/mis-citas')}`;
  for (const x of canales) {
    const id = uuid7(momento.getTime());
    await c.query(
      `INSERT INTO notificacion (id, cita_id, usuario_id, canal, plantilla, programada_para, evento_id, de_clinica, destino, asunto, texto)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [id, d.citaId ?? null, d.usuarioId, x.canal, d.evento, momento, eventoId, !!d.deClinica, x.destino, d.asunto, x.canal === 'correo' ? texto : `MediReserva: ${d.texto}`],
    );
    await encolar(c, 'notificacion.enviar', { id }, { ejecutarEn: momento, claveUnica: `notificacion.enviar:${id}:0` });
  }
  return eventoId;
}

interface FilaNotificacion {
  id: string;
  cita_id: string | null;
  usuario_id: string;
  canal: 'correo' | 'whatsapp';
  plantilla: string;
  programada_para: Date;
  resultado: string | null;
  intentos: number;
  evento_id: string | null;
  de_clinica: boolean;
  destino: string;
  asunto: string;
  texto: string;
}

/** Envío con reintentos por canal. Los recordatorios se verifican en el momento del envío (S-45). */
registrarManejador('notificacion.enviar', async ({ id }: { id: string }, ctx) => {
  const n = await uno<FilaNotificacion>(pool, 'SELECT * FROM notificacion WHERE id = $1', [id]);
  if (!n || n.resultado) return;
  const momento = ctx.ejecutarEn;
  if (n.plantilla.startsWith('recordatorio') && n.cita_id) {
    const cita = await uno<{ estado: string }>(pool, 'SELECT estado FROM cita WHERE id = $1', [n.cita_id]);
    if (cita?.estado !== 'Confirmada') {
      await pool.query('UPDATE notificacion SET resultado = $2 WHERE id = $1 AND resultado IS NULL', [id, T.descartadoCancelada]);
      return;
    }
  }
  let ok = true;
  let detalle = 'enviado';
  try {
    if (n.canal === 'correo') await enviarCorreoDirecto({ para: n.destino, asunto: n.asunto, texto: n.texto });
    else await enviarWhatsappDirecto({ numero: n.destino, texto: n.texto });
  } catch (e) {
    ok = false;
    detalle = String((e as Error).message ?? e);
  }
  await tx(async (c) => {
    const x = await uno<FilaNotificacion>(c, 'SELECT * FROM notificacion WHERE id = $1 FOR UPDATE', [id]);
    if (!x || x.resultado) return;
    const intentos = x.intentos + 1;
    const envio = { en: momento.toISOString(), canal: x.canal, plantilla: x.plantilla, resultado: ok ? 'enviado' : 'fallido', detalle };
    if (ok) {
      await c.query(
        `UPDATE notificacion SET resultado = 'enviado', enviada_en = $2, intentos = $3, ultimo_intento_en = $2, envios = envios || $4::jsonb WHERE id = $1`,
        [id, momento, intentos, JSON.stringify([envio])],
      );
      return;
    }
    const { valores: pv } = await parametrosVigentes(c);
    const reintentos = pv['PAR-25'] as number;
    if (intentos <= reintentos) {
      const espera = ESPERAS_MIN[intentos - 1] ?? ESPERAS_MIN[ESPERAS_MIN.length - 1] * (intentos - ESPERAS_MIN.length + 1);
      const prox = new Date(x.programada_para.getTime() + espera * 60_000);
      await c.query(`UPDATE notificacion SET intentos = $2, ultimo_intento_en = $3, envios = envios || $4::jsonb WHERE id = $1`, [id, intentos, momento, JSON.stringify([envio])]);
      await encolar(c, 'notificacion.enviar', { id }, { ejecutarEn: prox, claveUnica: `notificacion.enviar:${id}:${intentos}` });
      return;
    }
    await c.query(`UPDATE notificacion SET resultado = 'fallido', intentos = $2, ultimo_intento_en = $3, envios = envios || $4::jsonb WHERE id = $1`, [id, intentos, momento, JSON.stringify([envio])]);
    // Métrica de fallo de notificación (AC-8.3-02): toda notificación que agota los reintentos queda contada
    await c.query(`INSERT INTO monitoreo (tipo, detalle, creado_en) VALUES ('notificacion_fallida', $1, $2)`, [JSON.stringify({ notificacion: id, canal: x.canal, plantilla: x.plantilla, deClinica: x.de_clinica }), momento]);
    // Evento de la clínica sin ningún canal entregado: alerta a recepción para contacto telefónico (AC-8.3-02)
    if (x.de_clinica && x.evento_id) {
      const pendientes = await uno<{ n: number }>(c, `SELECT count(*)::int AS n FROM notificacion WHERE evento_id = $1 AND (resultado IS NULL OR resultado = 'enviado')`, [x.evento_id]);
      if (!pendientes?.n) await alertaLlamada(c, x.cita_id, x.usuario_id, momento, 'canales_fallidos');
    }
  });
});

/** Alerta de llamada para la recepción de la sede de la cita (AC-8.3-02, S-37, S-74). */
export async function alertaLlamada(c: Db, citaId: string | null, usuarioId: string, momento: Date, motivo: string, plazo?: string) {
  const f = citaId
    ? await uno<{ inicio: Date; zona: string; sede_id: string }>(
        c,
        `SELECT t.inicio, s.zona_iana AS zona, s.id AS sede_id FROM cita x JOIN turno t ON t.id = x.turno_id JOIN sede s ON s.id = t.sede_id WHERE x.id = $1`,
        [citaId],
      )
    : undefined;
  const u = await destinatario(c, usuarioId);
  if (!u) return;
  const cuando = f ? `${formatoFecha(f.inicio, f.zona)} ${formatoHora(f.inicio, f.zona)}` : '';
  const texto = plazo ? `Llamar a ${u.nombres.split(' ')[0]}: cita ${cuando} afectada, responder antes de las ${plazo}` : T.llamarPaciente(u.nombres.split(' ')[0], cuando);
  await c.query(
    `INSERT INTO alerta (tipo, clave, detalle, creada_en, sede_id) VALUES ('llamar_paciente', $1, $2, $3, $4) ON CONFLICT DO NOTHING`,
    [`${citaId ?? usuarioId}:${motivo}:${momento.toISOString()}`, JSON.stringify({ texto, citaId, usuarioId, celular: u.celular_e164, motivo }), momento, f?.sede_id ?? null],
  );
}

// ---------------------------------------------------------------- Recordatorios (HU-8.2)

/**
 * Programa los recordatorios con el PAR-16 congelado en la cita (S-104). Solo los que están en el futuro.
 * Un recordatorio que cae en el mantenimiento se envía a las 04:00 si la cita aún no empieza; si empieza a las 04:00
 * o antes, se descarta (S-49).
 */
export async function programarRecordatorios(c: Db, citaId: string, ahora: Date) {
  const f = await uno<{ paciente_id: string; codigo: string; inicio: Date; zona: string; par16: number[] | null; medico: string; sede: string; direccion: string; especialidad: string }>(
    c,
    `SELECT x.paciente_id, x.codigo, t.inicio, s.zona_iana AS zona, x.par16, m.nombre AS medico, s.nombre AS sede, s.direccion, e.nombre AS especialidad
     FROM cita x JOIN turno t ON t.id = x.turno_id JOIN sede s ON s.id = t.sede_id JOIN medico m ON m.id = t.medico_id JOIN especialidad e ON e.id = t.especialidad_id
     WHERE x.id = $1`,
    [citaId],
  );
  if (!f) return;
  const u = await destinatario(c, f.paciente_id);
  if (!u) return;
  const horas = Array.isArray(f.par16) ? f.par16 : [];
  const cuando = `${formatoFecha(f.inicio, f.zona)} a las ${formatoHora(f.inicio, f.zona)}`;
  const texto = `Te recordamos tu cita ${f.codigo} de ${f.especialidad} con ${f.medico} el ${cuando} en ${f.sede}, ${f.direccion}.`;
  for (const h of horas) {
    let programada = new Date(f.inicio.getTime() - h * 3600_000);
    if (programada.getTime() <= ahora.getTime()) continue;
    let resultado: string | null = null;
    if (enMantenimiento(programada, f.zona)) {
      const cuatro = instanteSede(fechaSede(programada, f.zona), '04:00:00', f.zona);
      if (f.inicio.getTime() <= cuatro.getTime()) resultado = T.descartadoInicio;
      else programada = cuatro;
    }
    const canales: { canal: 'correo' | 'whatsapp'; destino: string; texto: string }[] = [
      { canal: 'correo', destino: u.correo, texto: `Hola ${u.nombres.split(' ')[0]}:\n\n${texto}\n\nMis citas: ${enlaceWeb('/mis-citas')}` },
    ];
    if (u.whatsapp_activo && u.celular_e164) canales.push({ canal: 'whatsapp', destino: u.celular_e164, texto: `MediReserva: ${texto}` });
    for (const x of canales) {
      const id = uuid7(ahora.getTime());
      const r = await c.query(
        `INSERT INTO notificacion (id, cita_id, usuario_id, canal, plantilla, programada_para, destino, asunto, texto, resultado)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING`,
        [id, citaId, f.paciente_id, x.canal, `recordatorio_${h}h`, programada, x.destino, T.asuntoRecordatorio, x.texto, resultado],
      );
      if (r.rowCount && !resultado) await encolar(c, 'notificacion.enviar', { id }, { ejecutarEn: programada, claveUnica: `notificacion.enviar:${id}:0` });
    }
  }
}

/** Anula los recordatorios pendientes de la cita (cancelación o reprogramación). */
export async function anularRecordatorios(c: Db, citaId: string, motivo: string) {
  await c.query(`UPDATE notificacion SET resultado = $2 WHERE cita_id = $1 AND plantilla LIKE 'recordatorio%' AND resultado IS NULL`, [citaId, motivo]);
}

// ---------------------------------------------------------------- Consultas

@Controller()
export class NotificacionesController {
  /** Alertas de llamada para la recepción de sus sedes (todas para el Administrador general). */
  @Get('alertas/llamadas')
  async llamadas(@Req() req: Request) {
    const s = await exigirRol(req, ['recepcionista', 'admin_sede', 'admin_general'], 'Consulta de alertas de llamada');
    const filas = await q<{ id: number; detalle: { texto: string; celular: string | null }; creada_en: Date; sede_id: string | null }>(
      pool,
      `SELECT id, detalle, creada_en, sede_id FROM alerta WHERE tipo = 'llamar_paciente' AND ($1::boolean OR sede_id = ANY($2::uuid[])) ORDER BY creada_en DESC LIMIT 200`,
      [s.rol === 'admin_general', s.sedes],
    );
    return { alertas: filas.map((f) => ({ id: f.id, texto: f.detalle.texto, celular: f.detalle.celular, creadaEn: f.creada_en })) };
  }

  /** Envíos registrados de una cita: canal, plantilla, hora y resultado (TC-8.3-01). */
  @Get('admin/notificaciones')
  async envios(@Req() req: Request) {
    await exigirRol(req, ['admin_general'], 'Consulta de notificaciones');
    const cita = String(req.query.cita ?? '');
    const filas = await q(
      pool,
      `SELECT n.id, n.canal, n.plantilla, n.programada_para, n.enviada_en, n.resultado, n.intentos, n.envios, c.codigo
       FROM notificacion n LEFT JOIN cita c ON c.id = n.cita_id WHERE ($1 = '' OR c.codigo = $1 OR c.id::text = $1) ORDER BY n.programada_para, n.canal`,
      [cita],
    );
    return { envios: filas };
  }
}
