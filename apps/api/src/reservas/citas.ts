/**
 * HU-6.1 Mis citas · HU-8.1 Comprobante · HU-3.5 Agenda del día (RF-005, RF-006, RF-013, RNF-003, RNF-009, S-17, S-26, S-34, S-56, S-59, S-77).
 * Fechas límite y acciones se calculan en el servidor con la hora de la sede.
 */
import { Controller, Get, Param, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { fechaIsoValida, fechaSede, instanteSede, sumarDias } from '@medireserva/dominio';
import { formatoCOP, formatoFecha, formatoHora, formatoTarjeta, msg, T } from '@medireserva/mensajes';
import { Db, pool, q, tx, uno } from '../infra/db';
import { reloj } from '../infra/reloj';
import { parametrosVigentes } from '../infra/parametros';
import { denegar, exigirRol, SesionActiva } from '../infra/sesion';
import { esUuid, uuid7 } from '../infra/util';
import { encolar, registrarManejador } from '../infra/trabajos';
import { encolarCorreo, enlaceWeb } from '../infra/notificador';
import { diaSemanaTexto, finVentana, textoCancelacion } from './nucleo';

interface FilaCita {
  id: string;
  codigo: string;
  estado: string;
  monto: number;
  cobertura: string;
  par10: number | null;
  par11: number | null;
  par14: number | null;
  par15: number | null;
  reprogramaciones: number;
  plazo_respuesta: Date | null;
  motivo_estado: string | null;
  paciente_id: string;
  inicio: Date;
  fin: Date;
  medico: string;
  medico_id: string;
  especialidad: string;
  especialidad_id: string;
  sede: string;
  sede_id: string;
  direccion: string;
  zona: string;
  pago_estado: string | null;
  ultimos4: string | null;
  verificacion_desde: Date | null;
  ventana_min: number | null;
  reembolso_estado: string | null;
  reembolso_monto: number | null;
  reembolso_manual: boolean | null;
}

const SQL_CITAS = `SELECT c.id, c.codigo, c.estado, c.monto, c.cobertura, c.par10, c.par11, c.par14, c.par15, c.reprogramaciones, c.plazo_respuesta, c.motivo_estado, c.paciente_id,
    t.inicio, t.fin, m.nombre AS medico, m.id AS medico_id, e.nombre AS especialidad, e.id AS especialidad_id, s.nombre AS sede, s.id AS sede_id, s.direccion, s.zona_iana AS zona,
    p.estado AS pago_estado, p.ultimos4, p.verificacion_desde, p.ventana_min,
    r.estado AS reembolso_estado, r.monto AS reembolso_monto, r.manual AS reembolso_manual
  FROM cita c JOIN turno t ON t.id = c.turno_id JOIN medico m ON m.id = t.medico_id JOIN especialidad e ON e.id = t.especialidad_id JOIN sede s ON s.id = t.sede_id
  LEFT JOIN LATERAL (SELECT * FROM pago x WHERE x.cita_id = c.id ORDER BY x.creado_en DESC LIMIT 1) p ON true
  LEFT JOIN LATERAL (SELECT * FROM reembolso y WHERE y.pago_id = p.id ORDER BY y.creado_en DESC LIMIT 1) r ON true`;

function estadoDevolucion(f: FilaCita): string | null {
  if (!f.reembolso_estado) return null;
  if (f.reembolso_estado === 'Reembolsado') return T.devuelto;
  if (f.reembolso_estado === 'Reembolso fallido') return T.teContactaremos;
  return T.devolucionEnCurso;
}

/** Vista de una cita con sus acciones según estado y tiempo (AC-6.1-02). */
function vista(f: FilaCita, ahora: Date, pv: Record<string, any>) {
  const horas = (f.inicio.getTime() - ahora.getTime()) / 3600_000;
  const par10 = f.par10 ?? (pv['PAR-10'] as number);
  const acciones: string[] = [];
  let etiqueta: string | null = null;
  let detalle: string | null = null;
  let estadoVisible = f.estado;
  if (f.estado === 'Confirmada' && horas > 0) {
    if (f.reprogramaciones > 0) etiqueta = T.reprogramada;
    if (horas >= par10) acciones.push(T.accionCancelarSinCosto);
    else acciones.push((f.par11 ?? (pv['PAR-11'] as number)) >= 100 ? T.accionCancelarSinReembolso : T.accionCancelar);
    if (f.reprogramaciones < (f.par14 ?? (pv['PAR-14'] as number)) && horas >= (f.par15 ?? (pv['PAR-15'] as number))) acciones.push(T.accionReprogramar);
  } else if (f.estado === 'Reprogramación requerida') {
    etiqueta = T.accionRequerida;
    acciones.push(T.accionElegirTurno, T.accionCancelarRecibir);
  } else if (f.estado === 'Pago en verificación') {
    const enVentana = f.verificacion_desde && ahora.getTime() < finVentana(f.verificacion_desde, f.ventana_min ?? 30, f.zona).getTime();
    estadoVisible = enVentana ? T.pagoEnVerificacion : T.verificandoPago;
  } else if (f.estado === 'Expirada') {
    estadoVisible = T.pagoDevuelto;
    const dev = estadoDevolucion(f);
    detalle = dev === T.devolucionEnCurso ? T.devolucionEnCursoDetalle(formatoCOP(f.reembolso_monto ?? f.monto), f.ultimos4 ?? '') : dev;
  } else if (f.estado.startsWith('Cancelada') && f.reembolso_estado === 'Reembolsado') {
    detalle = msg('MSG-21', { monto: formatoCOP(f.reembolso_monto ?? f.monto).replace(' COP', '') });
  }
  return {
    id: f.id,
    codigo: f.codigo,
    estado: f.estado,
    estadoVisible,
    etiqueta,
    detalle,
    especialidad: f.especialidad,
    especialidadId: f.especialidad_id,
    sedeId: f.sede_id,
    medico: f.medico,
    sede: f.sede,
    direccion: f.direccion,
    fecha: formatoFecha(f.inicio, f.zona),
    hora: formatoHora(f.inicio, f.zona),
    dia: diaSemanaTexto(f.inicio, f.zona),
    titulo: `${f.especialidad} · ${formatoFecha(f.inicio, f.zona)} ${formatoHora(f.inicio, f.zona)}${f.estado === 'Expirada' ? ` · ${T.pagoDevuelto}` : ''}`,
    monto: f.monto,
    montoTexto: formatoCOP(f.monto),
    estadoPago: f.pago_estado ?? (f.monto === 0 && f.cobertura !== 'particular' ? T.pagoNoAplica : null),
    cobertura: f.cobertura,
    reprogramaciones: f.reprogramaciones,
    tarjeta: f.ultimos4 ? formatoTarjeta(f.ultimos4) : null,
    cancelacion: f.estado === 'Confirmada' ? textoCancelacion(f.inicio, par10, f.zona, f.par11 ?? (pv['PAR-11'] as number), ahora) : null,
    plazo: f.plazo_respuesta ? `${formatoFecha(f.plazo_respuesta, f.zona)} ${formatoHora(f.plazo_respuesta, f.zona)}` : null,
    acciones,
    motivo: f.motivo_estado,
  };
}

async function listar(db: Db, pacienteId: string, pestana: string, paginaN: number) {
  const ahora = reloj.now();
  const { valores: pv } = await parametrosVigentes(db);
  const filas = await q<FilaCita>(db, `${SQL_CITAS} WHERE c.paciente_id = $1`, [pacienteId]);
  const proximas: FilaCita[] = [];
  const historial: FilaCita[] = [];
  const hace24m = new Date(ahora.getTime());
  hace24m.setUTCMonth(hace24m.getUTCMonth() - 24);
  for (const f of filas) {
    if (f.estado === 'Confirmada' || f.estado === 'Reprogramación requerida') (f.inicio > ahora ? proximas : historial).push(f);
    else if (f.estado === 'Pago en verificación') {
      const enVentana = f.verificacion_desde && ahora.getTime() < finVentana(f.verificacion_desde, f.ventana_min ?? 30, f.zona).getTime();
      (enVentana ? proximas : historial).push(f);
    } else if (f.estado === 'Expirada') {
      if (f.reembolso_estado) historial.push(f); // Expirada sin cobro: no se muestra (S-34)
    } else historial.push(f);
  }
  proximas.sort((a, b) => a.inicio.getTime() - b.inicio.getTime());
  const hist = historial.filter((f) => f.inicio >= hace24m).sort((a, b) => b.inicio.getTime() - a.inicio.getTime());
  const tam = 20;
  const lista = pestana === 'historial' ? hist : proximas;
  const total = Math.max(1, Math.ceil(lista.length / tam));
  const n = Math.min(Math.max(1, paginaN || 1), total);
  return {
    pestana: pestana === 'historial' ? 'historial' : 'proximas',
    citas: lista.slice((n - 1) * tam, n * tam).map((f) => vista(f, ahora, pv)),
    pagina: n,
    totalPaginas: total,
    conteo: { proximas: proximas.length, historial: hist.length },
    vacio: filas.length === 0 || (proximas.length === 0 && hist.length === 0) ? { mensaje: T.sinCitas, accion: T.buscarCita } : null,
  };
}

// ---------------------------------------------------------------- Comprobante (HU-8.1)

/** PDF del comprobante en UTF-8 (WinAnsi de las fuentes estándar cubre tildes, ñ, diéresis y apóstrofos). */
export async function pdfComprobante(f: FilaCita & { paciente: string }, pv: Record<string, any>): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Comprobante ${f.codigo}`);
  doc.setProducer('MediReserva');
  const pagina = doc.addPage([595, 842]);
  const normal = await doc.embedFont(StandardFonts.Helvetica);
  const negrita = await doc.embedFont(StandardFonts.HelveticaBold);
  let y = 790;
  const linea = (texto: string, bold = false, tam = 12) => {
    pagina.drawText(texto, { x: 50, y, size: tam, font: bold ? negrita : normal, color: rgb(0.1, 0.1, 0.1) });
    y -= tam + 10;
  };
  linea('MediReserva · Comprobante de cita', true, 18);
  linea(`Código de la cita: ${f.codigo}`, true);
  linea(`Paciente: ${f.paciente}`);
  linea(`Médico: ${f.medico}`);
  linea(`Especialidad: ${f.especialidad}`);
  linea(`Sede: ${f.sede}, ${f.direccion}`);
  linea(`Fecha y hora: ${diaSemanaTexto(f.inicio, f.zona)} ${formatoFecha(f.inicio, f.zona)}, ${formatoHora(f.inicio, f.zona)} (hora de Bogotá)`);
  linea(`Valor pagado: ${formatoCOP(f.monto)}`);
  linea(`Cobertura: ${f.cobertura === 'particular' ? 'Particular' : f.cobertura}`);
  if (f.cobertura !== 'particular') linea(`Copago: ${formatoCOP(f.monto)}`);
  if (!f.ultimos4 && f.monto === 0) linea(`Pago: ${T.pagoNoAplica}`);
  if (f.ultimos4) linea(`Tarjeta: ${formatoTarjeta(f.ultimos4)}`);
  linea(`Política de cancelación: ${textoCancelacion(f.inicio, f.par10 ?? (pv['PAR-10'] as number), f.zona, f.par11 ?? (pv['PAR-11'] as number))}`);
  linea(`Mis citas: ${enlaceWeb('/mis-citas')}`);
  return Buffer.from(await doc.save());
}

registrarManejador('comprobante.enviar', async ({ citaId }: { citaId: string }) => {
  const f = await uno<FilaCita & { paciente: string; correo: string; celular_e164: string | null; whatsapp_activo: boolean }>(
    pool,
    `SELECT x.*, u.nombres || ' ' || u.apellidos AS paciente, u.correo, u.celular_e164, u.whatsapp_activo
     FROM (${SQL_CITAS} WHERE c.id = $1) x JOIN usuario u ON u.id = x.paciente_id`,
    [citaId],
  );
  if (!f || f.estado !== 'Confirmada') return;
  const { valores: pv } = await parametrosVigentes(pool);
  const pdf = await pdfComprobante(f, pv);
  const cancelacion = textoCancelacion(f.inicio, f.par10 ?? (pv['PAR-10'] as number), f.zona, f.par11 ?? (pv['PAR-11'] as number));
  const cuando = `${diaSemanaTexto(f.inicio, f.zona)} ${formatoFecha(f.inicio, f.zona)}, ${formatoHora(f.inicio, f.zona)}`;
  const texto = [
    `Hola ${f.paciente}:`,
    '',
    `Tu cita ${f.codigo} está confirmada.`,
    `${f.medico} · ${f.especialidad} · ${f.sede}, ${f.direccion}`,
    `${cuando} (hora de Bogotá)`,
    `Valor pagado: ${formatoCOP(f.monto)}${f.ultimos4 ? ` con la tarjeta ${formatoTarjeta(f.ultimos4)}` : ''}`,
    ...(f.cobertura !== 'particular' ? [`Cobertura: ${f.cobertura} · Copago: ${formatoCOP(f.monto)}`] : []),
    cancelacion,
    '',
    `Mis citas: ${enlaceWeb('/mis-citas')}`,
  ].join('\n');
  const ahora = reloj.now();
  await tx(async (c) => {
    await encolarCorreo(c, { para: f.correo, asunto: T.asuntoComprobante, texto, adjuntos: [{ nombre: `comprobante-${f.codigo}.pdf`, contenidoBase64: pdf.toString('base64'), tipo: 'application/pdf' }] });
    await c.query(`INSERT INTO notificacion (id, cita_id, usuario_id, canal, plantilla, programada_para) VALUES ($1,$2,$3,'correo','comprobante',$4) ON CONFLICT DO NOTHING`, [uuid7(), citaId, f.paciente_id, ahora]);
    if (f.whatsapp_activo && f.celular_e164) {
      const wa = `MediReserva: hola ${f.paciente}, tu cita ${f.codigo} con ${f.medico} (${f.especialidad}) es el ${cuando} en ${f.sede}, ${f.direccion}. ${cancelacion}.`;
      await encolar(c, 'whatsapp.enviar', { numero: f.celular_e164, texto: wa });
      await c.query(`INSERT INTO notificacion (id, cita_id, usuario_id, canal, plantilla, programada_para) VALUES ($1,$2,$3,'whatsapp','comprobante',$4) ON CONFLICT DO NOTHING`, [uuid7(), citaId, f.paciente_id, ahora]);
    }
  });
});

// ---------------------------------------------------------------- API

async function citaVisible(s: SesionActiva, id: string, accion: string): Promise<FilaCita & { paciente: string }> {
  const f = esUuid(id)
    ? await uno<FilaCita & { paciente: string }>(pool, `SELECT x.*, u.nombres || ' ' || u.apellidos AS paciente FROM (${SQL_CITAS} WHERE c.id = $1) x JOIN usuario u ON u.id = x.paciente_id`, [id])
    : undefined;
  const permitido =
    !!f &&
    (s.rol === 'paciente'
      ? f.paciente_id === s.usuarioId
      : s.rol === 'admin_general' || (s.rol === 'medico' ? f.medico_id === s.medicoId : s.sedes.includes(f.sede_id)));
  // 403 idéntico para recursos ajenos e inexistentes (AC-1.5-03)
  if (!permitido) return denegar(s, accion, 'cita', id);
  return f!;
}

@Controller()
export class CitasController {
  @Get('mis-citas')
  async misCitas(@Query('pestana') pestana: string, @Query('pagina') pagina: string, @Req() req: Request) {
    const s = await exigirRol(req, ['paciente'], 'Consulta de mis citas');
    return listar(pool, s.usuarioId, pestana, Number(pagina));
  }

  @Get('pacientes/:id/citas')
  async dePaciente(@Param('id') id: string, @Query('pestana') pestana: string, @Req() req: Request) {
    const s = await exigirRol(req, ['paciente', 'recepcionista', 'admin_sede', 'admin_general'], 'Consulta de citas de paciente', 'usuario', id);
    if (s.rol === 'paciente' && s.usuarioId !== id) return denegar(s, 'Consulta de citas de paciente', 'usuario', id);
    if (!esUuid(id)) return denegar(s, 'Consulta de citas de paciente', 'usuario', id);
    return listar(pool, id, pestana, 1);
  }

  @Get('citas/:id')
  async ver(@Param('id') id: string, @Req() req: Request) {
    const s = await exigirRol(req, ['paciente', 'medico', 'recepcionista', 'admin_sede', 'admin_general'], 'Consulta de cita', 'cita', id);
    const f = await citaVisible(s, id, 'Consulta de cita');
    const { valores: pv } = await parametrosVigentes(pool);
    return vista(f, reloj.now(), pv);
  }

  @Get('citas/:id/comprobante')
  async comprobante(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    const s = await exigirRol(req, ['paciente', 'medico', 'recepcionista', 'admin_sede', 'admin_general'], 'Descarga de comprobante', 'cita', id);
    const f = await citaVisible(s, id, 'Descarga de comprobante');
    if (f.estado !== 'Confirmada') return res.status(409).json({ codigo: 'SIN_COMPROBANTE', mensaje: 'Esta cita no tiene comprobante' });
    const { valores: pv } = await parametrosVigentes(pool);
    const pdf = await pdfComprobante(f, pv);
    res.setHeader('content-type', 'application/pdf');
    res.setHeader('content-disposition', `attachment; filename="comprobante-${f.codigo}.pdf"`);
    res.send(pdf);
  }

  /** HU-3.5 Agenda del día: el médico ve la suya; recepción y Admin. de sede, la de sus sedes. Sin datos de tarjeta. */
  @Get('agenda-dia')
  async agendaDia(@Query('fecha') fecha: string, @Query('medicoId') medicoId: string, @Query('sedeId') sedeId: string, @Req() req: Request) {
    const s = await exigirRol(req, ['medico', 'recepcionista', 'admin_sede', 'admin_general'], 'Consulta de agenda del día');
    // AC-3.5-03: pedir la agenda de una sede ajena responde 403 y queda auditado
    if (sedeId !== undefined && (!esUuid(sedeId) || (s.rol !== 'admin_general' && s.rol !== 'medico' && !s.sedes.includes(sedeId))))
      return denegar(s, 'Consulta de agenda del día', 'sede', sedeId);
    const ahora = reloj.now();
    const dia = fechaIsoValida(fecha) ? fecha : fechaSede(ahora);
    const ini = instanteSede(dia, '00:00');
    const fin = instanteSede(sumarDias(dia, 1), '00:00');
    const filas = await q<FilaCita & { paciente: string; tipo_doc: string | null; documento: string | null }>(
      pool,
      `SELECT x.*, u.nombres || ' ' || u.apellidos AS paciente, u.tipo_doc, u.documento_original AS documento
       FROM (${SQL_CITAS} WHERE t.inicio >= $1 AND t.inicio < $2 AND c.estado NOT IN ('Expirada','Pago en verificación','Retenida')) x
       JOIN usuario u ON u.id = x.paciente_id ORDER BY x.inicio`,
      [ini, fin],
    );
    const visibles = filas.filter((f) =>
      (s.rol === 'admin_general' ? true : s.rol === 'medico' ? f.medico_id === s.medicoId : s.sedes.includes(f.sede_id)) &&
      (!esUuid(medicoId) || f.medico_id === medicoId) &&
      (!esUuid(sedeId) || f.sede_id === sedeId),
    );
    const medicos = new Map<string, string>();
    for (const f of filas) if (s.rol === 'admin_general' || s.sedes.includes(f.sede_id)) medicos.set(f.medico_id, f.medico);
    return {
      titulo: T.agendaDeHoy,
      fecha: textoFecha(dia),
      medicos: [...medicos.entries()].map(([id, nombre]) => ({ id, nombre })),
      citas: visibles.map((f) => ({
        id: f.id,
        hora: formatoHora(f.inicio, f.zona),
        paciente: f.paciente,
        documento: f.documento ? `${f.tipo_doc ?? ''} ${f.documento}`.trim() : null,
        especialidad: f.especialidad,
        medico: f.medico,
        sede: f.sede,
        estado: f.estado,
        estadoPago: f.pago_estado ?? 'No aplica',
        cobertura: f.cobertura === 'particular' ? 'Particular' : f.cobertura,
      })),
    };
  }
}

function textoFecha(iso: string) {
  const [a, m, d] = iso.split('-');
  return `${d}/${m}/${a}`;
}
