/**
 * Puerto Notificador (correo y WhatsApp). En QA el correo va a Mailpit (SMTP) y WhatsApp al simulador.
 * Los envíos se encolan como trabajos (outbox) para igualar tiempos y no perder efectos.
 */
import nodemailer from 'nodemailer';
import { config } from '../config';
import { Db } from './db';
import { encolar, registrarManejador } from './trabajos';

const transporte = nodemailer.createTransport({
  host: config.smtpHost,
  port: config.smtpPort,
  secure: false,
  ignoreTLS: true,
});

export interface Correo {
  para: string;
  asunto: string;
  texto: string;
  html?: string;
  adjuntos?: { nombre: string; contenidoBase64: string; tipo: string }[];
}

export async function encolarCorreo(db: Db, correo: Correo) {
  await encolar(db, 'correo.enviar', correo);
}

/** Envío inmediato (lo usan los manejadores que registran cada intento, HU-8.3). */
export async function enviarCorreoDirecto(c: Correo) {
  await transporte.sendMail({
    from: 'MediReserva <no-responder@medireserva.co>',
    to: c.para,
    subject: c.asunto,
    text: c.texto,
    html: c.html,
  });
}

export async function enviarWhatsappDirecto(m: { numero: string; texto: string }) {
  const r = await fetch(`${config.simuladoresUrl}/whatsapp/enviar`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(m),
    signal: AbortSignal.timeout(10_000),
  });
  if (!r.ok) throw new Error(`WhatsApp respondió ${r.status}`);
}

registrarManejador('correo.enviar', async (c: Correo) => {
  await transporte.sendMail({
    from: 'MediReserva <no-responder@medireserva.co>',
    to: c.para,
    subject: c.asunto,
    text: c.texto,
    html: c.html,
    attachments: c.adjuntos?.map((a) => ({ filename: a.nombre, content: Buffer.from(a.contenidoBase64, 'base64'), contentType: a.tipo })),
  });
});

registrarManejador('nada', async () => undefined);

registrarManejador('whatsapp.enviar', async (m: { numero: string; texto: string }) => {
  const r = await fetch(`${config.simuladoresUrl}/whatsapp/enviar`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(m),
  });
  if (!r.ok) throw new Error(`WhatsApp respondió ${r.status}`);
});

export function enlaceWeb(ruta: string) {
  return `${config.webUrl}${ruta}`;
}
