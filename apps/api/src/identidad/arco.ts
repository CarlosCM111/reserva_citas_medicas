/**
 * HU-1.6 Derechos del titular (RF-017, RNF-003, RNF-011; Ley 1581 de 2012; S-48, S-51, S-61, H-16).
 * - Copia de los datos en PDF y JSON con fecha límite de 10 días hábiles (sin fines de semana ni festivos, S-51).
 * - Supresión: desactiva y anonimiza la cuenta; pagos y auditoría se conservan bloqueados por obligación legal.
 *   No procede con citas futuras activas, pagos en verificación ni devoluciones pendientes o fallidas (S-61, H-16).
 * - El cambio de celular se confirma con el código de PAR-27 (ver celular.ts).
 */
import { Body, Controller, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { fechaSede, sumarDiasHabiles } from '@medireserva/dominio';
import { formatoCOP, formatoFecha, formatoHora, RESULTADO, T } from '@medireserva/mensajes';
import { Db, pool, q, tx, uno } from '../infra/db';
import { reloj } from '../infra/reloj';
import { err } from '../infra/errores';
import { auditar } from '../infra/auditoria';
import { encolarCorreo, enlaceWeb } from '../infra/notificador';
import { actor, denegar, exigirRol } from '../infra/sesion';
import { esUuid, uuid7 } from '../infra/util';

const ZONA = 'America/Bogota';
const PLAZO_DIAS_HABILES = 10;
const fechaTexto = (iso: string) => iso.split('-').reverse().join('/');

/** Datos del titular: perfil, consentimientos, preferencias y citas (sin datos de tarjeta más allá de los últimos 4). */
async function datosTitular(db: Db, usuarioId: string) {
  const u = await uno<Record<string, any>>(
    db,
    `SELECT tipo_doc, documento_original, nombres, apellidos, nacimiento, correo, celular_e164, estado_celular, whatsapp_activo, creado_en
     FROM usuario WHERE id = $1`,
    [usuarioId],
  );
  const consentimientos = await q(db, 'SELECT tipo, version, otorgado_en, canal, revocado_en FROM consentimiento WHERE usuario_id = $1 ORDER BY otorgado_en', [usuarioId]);
  const citas = await q<{ codigo: string; estado: string; inicio: Date; zona: string; especialidad: string; medico: string; sede: string; monto: number; cobertura: string }>(
    db,
    `SELECT x.codigo, x.estado, t.inicio, s.zona_iana AS zona, e.nombre AS especialidad, m.nombre AS medico, s.nombre AS sede, x.monto, x.cobertura
     FROM cita x JOIN turno t ON t.id = x.turno_id JOIN sede s ON s.id = t.sede_id JOIN especialidad e ON e.id = t.especialidad_id JOIN medico m ON m.id = t.medico_id
     WHERE x.paciente_id = $1 AND x.estado <> 'Retenida' ORDER BY t.inicio`,
    [usuarioId],
  );
  const pagos = await q(db, `SELECT referencia, estado, monto, ultimos4, enviado_en FROM pago WHERE paciente_id = $1 ORDER BY enviado_en`, [usuarioId]);
  return {
    generadoEn: reloj.now().toISOString(),
    perfil: {
      tipoDocumento: u?.tipo_doc,
      documento: u?.documento_original,
      nombres: u?.nombres,
      apellidos: u?.apellidos,
      nacimiento: u?.nacimiento,
      correo: u?.correo,
      celular: u?.celular_e164,
      estadoCelular: u?.estado_celular,
      whatsapp: u?.whatsapp_activo,
      creadoEn: u?.creado_en,
    },
    consentimientos,
    citas: citas.map((c) => ({
      codigo: c.codigo,
      estado: c.estado,
      fecha: formatoFecha(c.inicio, c.zona),
      hora: formatoHora(c.inicio, c.zona),
      especialidad: c.especialidad,
      medico: c.medico,
      sede: c.sede,
      monto: c.monto,
      cobertura: c.cobertura,
    })),
    pagos,
  };
}

type Datos = Awaited<ReturnType<typeof datosTitular>>;

async function pdfDatos(d: Datos): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.setTitle('Mis datos personales');
  doc.setProducer('MediReserva');
  const normal = await doc.embedFont(StandardFonts.Helvetica);
  const negrita = await doc.embedFont(StandardFonts.HelveticaBold);
  let pagina = doc.addPage([595, 842]);
  let y = 790;
  const linea = (texto: string, bold = false, tam = 11) => {
    if (y < 60) {
      pagina = doc.addPage([595, 842]);
      y = 790;
    }
    pagina.drawText(texto.slice(0, 95), { x: 50, y, size: tam, font: bold ? negrita : normal, color: rgb(0.1, 0.1, 0.1) });
    y -= tam + 8;
  };
  const p = d.perfil;
  linea('MediReserva · Mis datos personales', true, 16);
  linea(`Generado: ${d.generadoEn}`);
  linea('Perfil', true, 13);
  linea(`Nombre: ${p.nombres} ${p.apellidos}`);
  linea(`Documento: ${p.tipoDocumento ?? ''} ${p.documento ?? ''}`);
  linea(`Correo: ${p.correo}`);
  linea(`Celular: ${p.celular ?? 'sin registrar'} (${p.estadoCelular})`);
  linea(`WhatsApp: ${p.whatsapp ? 'autorizado' : 'no autorizado'}`);
  linea('Consentimientos', true, 13);
  for (const c of d.consentimientos as any[]) linea(`${c.tipo} · versión ${c.version ?? '-'} · ${new Date(c.otorgado_en).toISOString()}${c.revocado_en ? ' (revocado)' : ''}`);
  linea('Citas', true, 13);
  if (!d.citas.length) linea('Sin citas');
  for (const c of d.citas) linea(`${c.codigo} · ${c.fecha} ${c.hora} · ${c.especialidad} · ${c.medico} · ${c.sede} · ${c.estado} · ${formatoCOP(c.monto)}`);
  return Buffer.from(await doc.save());
}

/** Motivo por el que no se puede suprimir la cuenta, o null (AC-1.6-03). */
async function impedimentoSupresion(db: Db, usuarioId: string, ahora: Date): Promise<string | null> {
  const futuras = await uno(
    db,
    `SELECT 1 FROM cita x JOIN turno t ON t.id = x.turno_id WHERE x.paciente_id = $1 AND x.estado IN ('Confirmada','Reprogramación requerida') AND t.fin > $2 LIMIT 1`,
    [usuarioId, ahora],
  );
  if (futuras) return T.cancelaCitasAntes;
  const verif = await uno(
    db,
    `SELECT 1 FROM pago WHERE paciente_id = $1 AND estado IN ('Pendiente','En autenticación','En verificación') LIMIT 1`,
    [usuarioId],
  );
  if (verif) return T.pagoVerificacionSupresion;
  const fallido = await uno(db, `SELECT 1 FROM reembolso r JOIN pago p ON p.id = r.pago_id WHERE p.paciente_id = $1 AND r.estado = 'Reembolso fallido' LIMIT 1`, [usuarioId]);
  if (fallido) return T.devolucionFallidaSupresion;
  const pend = await uno<{ monto: number }>(
    db,
    `SELECT sum(r.monto)::int AS monto FROM reembolso r JOIN pago p ON p.id = r.pago_id WHERE p.paciente_id = $1 AND r.estado = 'Reembolso pendiente' HAVING count(*) > 0`,
    [usuarioId],
  );
  if (pend) return T.devolucionEnCursoSupresion(formatoCOP(pend.monto));
  return null;
}

@Controller('mis-datos')
export class ArcoController {
  /** "Descargar mis datos": la copia se prepara de inmediato y el plazo legal se muestra en días hábiles. */
  @Post('copia')
  @HttpCode(201)
  async solicitarCopia(@Req() req: Request) {
    const s = await exigirRol(req, ['paciente'], 'Solicitud de copia de datos', 'usuario');
    return tx(async (c) => {
      const ahora = reloj.now();
      const festivos = (await q<{ fecha: string }>(c, 'SELECT fecha FROM festivo')).map((f) => f.fecha);
      const limite = sumarDiasHabiles(fechaSede(ahora, ZONA), PLAZO_DIAS_HABILES, festivos);
      const id = uuid7(ahora.getTime());
      const datos = await datosTitular(c, s.usuarioId);
      await c.query(`INSERT INTO solicitud_arco (id, usuario_id, tipo, creada_en, fecha_limite, entregada_en, datos) VALUES ($1,$2,'copia',$3,$4,$3,$5)`, [
        id,
        s.usuarioId,
        ahora,
        limite,
        JSON.stringify(datos),
      ]);
      await encolarCorreo(c, {
        para: datos.perfil.correo,
        asunto: T.asuntoCopiaDatos,
        texto: `Hola ${String(datos.perfil.nombres).split(' ')[0]}:\n\n${T.copiaLista}\n${enlaceWeb(`/cuenta?copia=${id}`)}`,
      });
      await auditar(actor(s), { accion: 'Solicitud de copia de datos', entidad: 'usuario', entidadId: s.usuarioId, detalle: { solicitud: id, fechaLimite: limite }, resultado: RESULTADO.exito }, c);
      return { id, fechaLimite: fechaTexto(limite), mensaje: T.copiaSolicitada(fechaTexto(limite)) };
    });
  }

  /** Descarga de la copia en JSON o PDF (solo el titular). */
  @Get('copia/:id/:formato')
  async descargar(@Param('id') id: string, @Param('formato') formato: string, @Req() req: Request, @Res() res: Response) {
    const s = await exigirRol(req, ['paciente'], 'Descarga de copia de datos', 'solicitud_arco', id);
    const r = esUuid(id) ? await uno<{ usuario_id: string; datos: Datos }>(pool, `SELECT usuario_id, datos FROM solicitud_arco WHERE id = $1 AND tipo = 'copia'`, [id]) : undefined;
    if (!r || r.usuario_id !== s.usuarioId) return denegar(s, 'Descarga de copia de datos', 'solicitud_arco', id);
    await auditar(actor(s), { accion: 'Descarga de copia de datos', entidad: 'solicitud_arco', entidadId: id, detalle: { formato }, resultado: RESULTADO.exito });
    if (formato === 'pdf') {
      res.setHeader('content-type', 'application/pdf');
      res.setHeader('content-disposition', 'attachment; filename="mis-datos.pdf"');
      return res.send(await pdfDatos(r.datos));
    }
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('content-disposition', 'attachment; filename="mis-datos.json"');
    return res.send(JSON.stringify(r.datos, null, 2));
  }

  /** "Eliminar mi cuenta": desactiva y anonimiza; conserva pagos y auditoría bloqueados (AC-1.6-02, AC-1.6-03). */
  @Post('supresion')
  @HttpCode(200)
  async suprimir(@Body() b: { confirmar?: boolean }, @Req() req: Request) {
    const s = await exigirRol(req, ['paciente'], 'Supresión de cuenta', 'usuario');
    return tx(async (c) => {
      const ahora = reloj.now();
      await c.query('SELECT 1 FROM usuario WHERE id = $1 FOR UPDATE', [s.usuarioId]);
      const motivo = await impedimentoSupresion(c, s.usuarioId, ahora);
      if (motivo) {
        await auditar(actor(s), { accion: 'Supresión de cuenta', entidad: 'usuario', entidadId: s.usuarioId, detalle: { motivo }, resultado: RESULTADO.rechazado }, c);
        throw err.conflicto(motivo, 'SUPRESION_NO_PERMITIDA');
      }
      if (b?.confirmar !== true) return { requiereConfirmar: true, mensaje: 'Confirma para eliminar tu cuenta. Esta acción no se puede deshacer' };
      const u = await uno<{ correo: string; nombres: string }>(c, 'SELECT correo, nombres FROM usuario WHERE id = $1', [s.usuarioId]);
      const marca = s.usuarioId;
      await c.query(
        `UPDATE usuario SET nombres = 'Titular', apellidos = 'suprimido', correo = $2, documento_canonico = $3, documento_original = $3, nacimiento = NULL,
           celular_e164 = NULL, whatsapp_activo = false, hash_clave = NULL, mfa_secreto = NULL, activo = false, anonimizado = true, suprimido_en = $4
         WHERE id = $1`,
        [s.usuarioId, `suprimido-${s.usuarioId}@anonimo.invalid`, `SUPRIMIDO-${marca}`, ahora],
      );
      await c.query('DELETE FROM sesion WHERE usuario_id = $1', [s.usuarioId]);
      await c.query('UPDATE pago SET bloqueado_legal = true, token = NULL WHERE paciente_id = $1', [s.usuarioId]);
      await c.query(`UPDATE notificacion SET destino = 'suprimido' WHERE usuario_id = $1`, [s.usuarioId]);
      await c.query(`INSERT INTO solicitud_arco (id, usuario_id, tipo, creada_en, entregada_en) VALUES ($1,$2,'supresion',$3,$3)`, [uuid7(ahora.getTime()), s.usuarioId, ahora]);
      // El aviso de confirmación sale al correo anterior antes de borrarlo del perfil
      if (u) await encolarCorreo(c, { para: u.correo, asunto: T.asuntoCuentaEliminada, texto: `Hola ${u.nombres.split(' ')[0]}:\n\n${T.cuentaEliminada}` });
      await auditar(actor(s), { accion: 'Supresión de cuenta', entidad: 'usuario', entidadId: s.usuarioId, resultado: RESULTADO.exito }, c);
      return { mensaje: T.cuentaEliminada };
    });
  }
}
