/**
 * Simuladores controlables de terceros (T-0.4, RNF-018 CV-02, RNF-004, RNF-016).
 * Pasarela con 3-D Secure y webhooks firmados, EPS, SMS/voz, WhatsApp, CAPTCHA y contraseñas comprometidas.
 * Cada simulador tiene una API de control (/control/...) y un registro de envíos consultable.
 * No hay datos reales ni credenciales: solo valores de prueba del entorno local.
 */
import express, { Request, Response } from 'express';
import { createHash, createHmac, randomUUID } from 'node:crypto';

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false }));

const PUERTO = Number(process.env.PUERTO ?? 4100);
const SECRETO_WEBHOOK = process.env.SECRETO_WEBHOOK_PASARELA ?? 'secreto-de-prueba-solo-qa';
const URL_WEBHOOK = process.env.URL_WEBHOOK_PASARELA ?? 'http://api:4000/pasarela/webhook';
const CLAVES_COMPROMETIDAS = (process.env.CLAVES_COMPROMETIDAS ?? 'Password1234,Contrasena123,Qwerty123456,Colombia2026').split(',');

const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ahora = () => new Date().toISOString();

// ---------------------------------------------------------------- SMS, voz y WhatsApp
type Canal = 'sms' | 'voz' | 'whatsapp';
type Modo = 'ok' | 'caida' | 'timeout';
const modos: Record<Canal, Modo> = { sms: 'ok', voz: 'ok', whatsapp: 'ok' };
const mensajes: Record<Canal, { id: string; numero: string; texto: string; codigo?: string; en: string; resultado: string }[]> = { sms: [], voz: [], whatsapp: [] };

for (const canal of ['sms', 'voz', 'whatsapp'] as Canal[]) {
  app.post(`/${canal}/enviar`, async (req: Request, res: Response) => {
    const { numero, texto, codigo } = req.body ?? {};
    const m = modos[canal];
    if (m === 'timeout') {
      await dormir(Number(process.env.DEMORA_TIMEOUT_MS ?? 15000));
      mensajes[canal].push({ id: randomUUID(), numero, texto, codigo, en: ahora(), resultado: 'timeout' });
      return res.status(504).json({ error: 'timeout' });
    }
    if (m === 'caida') {
      mensajes[canal].push({ id: randomUUID(), numero, texto, codigo, en: ahora(), resultado: 'caida' });
      return res.status(503).json({ error: 'no disponible' });
    }
    const id = randomUUID();
    mensajes[canal].push({ id, numero, texto, codigo, en: ahora(), resultado: 'enviado' });
    res.json({ id, estado: 'enviado' });
  });
  app.post(`/control/${canal}/modo`, (req, res) => {
    modos[canal] = req.body?.modo ?? 'ok';
    res.json({ canal, modo: modos[canal] });
  });
  app.get(`/control/${canal}/mensajes`, (req, res) => {
    const n = req.query.numero as string | undefined;
    res.json(mensajes[canal].filter((x) => !n || x.numero === n));
  });
}

// ---------------------------------------------------------------- CAPTCHA
app.post('/captcha/verificar', (req, res) => {
  res.json({ valido: req.body?.token === 'captcha-valido' });
});

// ---------------------------------------------------------------- Contraseñas comprometidas (k-anonimato)
app.get('/pwned/range/:prefijo', (req, res) => {
  const p = String(req.params.prefijo).toUpperCase();
  const lineas = CLAVES_COMPROMETIDAS.map((c) => createHash('sha1').update(c).digest('hex').toUpperCase())
    .filter((h) => h.startsWith(p))
    .map((h) => `${h.slice(5)}:1000`);
  res.type('text/plain').send(lineas.join('\n'));
});

// ---------------------------------------------------------------- Pasarela (Wompi simulado)
type EstadoTx = 'PENDING' | 'APPROVED' | 'DECLINED' | 'VOIDED' | 'ERROR';
interface Transaccion {
  id: string;
  referencia: string;
  monto: number;
  ultimos4: string;
  franquicia: string;
  estado: EstadoTx;
  motivo?: string;
  desafio?: { abierto: boolean; resultado?: 'aprobar' | 'rechazar' | 'cancelar' | 'vencer' };
  creadaEn: string;
  /** Fecha de operación (día de la sede) que informa el comercio; es la que usa el reporte diario. */
  fecha: string;
  llaveIdempotencia: string;
  reembolsos: { id: string; monto: number; en: string }[];
}
const transacciones = new Map<string, Transaccion>();
const porLlave = new Map<string, string>();
const controlPasarela = {
  demoraMs: 0,
  caida: false,
  sinRespuesta: false,
  /** Las transacciones nuevas quedan PENDING sin desafío hasta que el control fije su resultado. */
  pendiente: false,
  /** El reembolso falla (tarjeta original cancelada) aunque la pasarela esté arriba. */
  reembolsoFalla: false,
  creadas: 0,
  consultas: [] as { referencia: string; en: string }[],
};
const tokens = new Map<string, { ultimos4: string; franquicia: string; pan: string }>();
const webhooksEnviados: unknown[] = [];

/** Tokenización (campos alojados): el navegador manda la tarjeta aquí, nunca a la API (SAQ A). */
app.post('/pasarela/tokens', (req, res) => {
  const pan = String(req.body?.numero ?? '').replace(/\D/g, '');
  if (pan.length < 13) return res.status(400).json({ error: 'tarjeta inválida' });
  const token = `tok_prueba_${randomUUID()}`;
  tokens.set(token, { pan, ultimos4: pan.slice(-4), franquicia: pan.startsWith('4') ? 'VISA' : 'MASTERCARD' });
  res.json({ token, ultimos4: pan.slice(-4), franquicia: pan.startsWith('4') ? 'VISA' : 'MASTERCARD' });
});

function firmar(cuerpo: object, marca: number) {
  return createHmac('sha256', SECRETO_WEBHOOK).update(`${marca}.${JSON.stringify(cuerpo)}`).digest('hex');
}

async function enviarWebhook(t: Transaccion, marcaTiempo?: number) {
  const evento = { id: `evt_${randomUUID()}`, tipo: 'transaction.updated', datos: { id: t.id, referencia: t.referencia, estado: t.estado, monto: t.monto } };
  const marca = marcaTiempo ?? Math.floor(Date.now() / 1000);
  const firma = firmar(evento, marca);
  webhooksEnviados.push({ evento, marca, firma });
  await fetch(URL_WEBHOOK, { method: 'POST', headers: { 'content-type': 'application/json', 'x-firma': firma, 'x-marca-tiempo': String(marca) }, body: JSON.stringify(evento) }).catch(() => undefined);
  return { evento, marca, firma };
}

app.post('/pasarela/transacciones', async (req, res) => {
  if (controlPasarela.caida) return res.status(503).json({ error: 'pasarela no disponible' });
  if (controlPasarela.demoraMs) await dormir(controlPasarela.demoraMs);
  const { token, monto, referencia, llaveIdempotencia, fechaOperacion } = req.body ?? {};
  const previa = porLlave.get(llaveIdempotencia);
  if (previa) return res.json(transacciones.get(previa));
  const tk = tokens.get(token);
  if (!tk) return res.status(400).json({ error: 'token inválido' });
  controlPasarela.creadas++;
  const t: Transaccion = {
    id: `tx_${randomUUID()}`,
    referencia,
    monto,
    ultimos4: tk.ultimos4,
    franquicia: tk.franquicia,
    estado: 'PENDING',
    creadaEn: ahora(),
    fecha: String(fechaOperacion ?? ahora().slice(0, 10)),
    llaveIdempotencia,
    reembolsos: [],
  };
  if (tk.pan === '4000000000003220') t.desafio = { abierto: true };
  else if (controlPasarela.pendiente) t.estado = 'PENDING';
  else if (tk.pan === '4111111111111111') t.estado = 'APPROVED';
  else if (tk.pan === '4000000000009995') {
    t.estado = 'DECLINED';
    t.motivo = 'fondos insuficientes';
  } else t.estado = 'APPROVED';
  if (controlPasarela.sinRespuesta) {
    // La pasarela recibe el cobro y lo deja Pendiente, pero nunca responde: la API vence por PAR-07
    t.estado = 'PENDING';
    delete t.desafio;
    transacciones.set(t.id, t);
    porLlave.set(llaveIdempotencia, t.id);
    return;
  }
  transacciones.set(t.id, t);
  porLlave.set(llaveIdempotencia, t.id);
  res.json({ ...t, urlDesafio: t.desafio ? `/pasarela/desafio/${t.id}` : undefined });
});

app.get('/pasarela/transacciones/:id', (req, res) => {
  const t = transacciones.get(req.params.id) ?? [...transacciones.values()].find((x) => x.referencia === req.params.id);
  controlPasarela.consultas.push({ referencia: req.params.id, en: ahora() });
  if (controlPasarela.caida) return res.status(503).json({ error: 'no disponible' });
  if (!t) return res.status(404).json({ error: 'no existe' });
  res.json(t);
});

app.post('/pasarela/transacciones/:id/anular', (req, res) => {
  const t = transacciones.get(req.params.id);
  if (!t) return res.status(404).json({ error: 'no existe' });
  if (t.estado === 'PENDING') {
    t.estado = 'VOIDED';
    if (t.desafio) t.desafio.abierto = false;
  }
  res.json(t);
});

app.post('/pasarela/transacciones/:id/reembolsos', (req, res) => {
  const t = transacciones.get(req.params.id);
  if (!t) return res.status(404).json({ error: 'no existe' });
  if (controlPasarela.caida || controlPasarela.reembolsoFalla) return res.status(503).json({ error: 'no disponible' });
  const llave = req.body?.llaveIdempotencia;
  const previo = t.reembolsos.find((r) => r.id === llave);
  if (previo) return res.json(previo);
  const total = t.reembolsos.reduce((s, r) => s + r.monto, 0);
  const monto = Number(req.body?.monto);
  if (!(monto > 0) || total + monto > t.monto) return res.status(400).json({ error: 'monto inválido' });
  const r = { id: llave ?? randomUUID(), monto, en: ahora() };
  t.reembolsos.push(r);
  res.json(r);
});

/** Control del desafío 3-D Secure: aprobar, rechazar, cancelar o dejar vencer. */
app.post('/control/pasarela/desafio/:id', async (req, res) => {
  const t = transacciones.get(req.params.id);
  if (!t?.desafio) return res.status(404).json({ error: 'sin desafío' });
  res.json(resolverDesafio(t, req.body?.resultado, req.body?.cobrar !== false));
});
app.post('/control/pasarela', (req, res) => {
  Object.assign(controlPasarela, {
    demoraMs: Number(req.body?.demoraMs ?? controlPasarela.demoraMs),
    caida: req.body?.caida ?? controlPasarela.caida,
    sinRespuesta: req.body?.sinRespuesta ?? controlPasarela.sinRespuesta,
    pendiente: req.body?.pendiente ?? controlPasarela.pendiente,
    reembolsoFalla: req.body?.reembolsoFalla ?? controlPasarela.reembolsoFalla,
  });
  res.json(controlPasarela);
});
/** Fuerza el resultado de una transacción (éxito tardío, rechazo) y opcionalmente envía el webhook firmado. */
app.post('/control/pasarela/transacciones/:id', async (req, res) => {
  const t = transacciones.get(req.params.id);
  if (!t) return res.status(404).json({ error: 'no existe' });
  if (req.body?.estado) t.estado = req.body.estado;
  const w = req.body?.webhook ? await enviarWebhook(t, req.body?.marcaTiempo) : null;
  res.json({ transaccion: t, webhook: w });
});
app.get('/control/pasarela/transacciones', (_req, res) => res.json([...transacciones.values()]));
app.get('/control/pasarela/consultas', (_req, res) => res.json(controlPasarela.consultas));
app.get('/control/pasarela/webhooks', (_req, res) => res.json(webhooksEnviados));

/** Resultado del desafío 3-D Secure. Con cobrar = false el banco autentica pero la pasarela aún no responde el cobro. */
function resolverDesafio(t: Transaccion, resultado: 'aprobar' | 'rechazar' | 'cancelar' | 'vencer', cobrar = true) {
  t.desafio = { abierto: resultado === 'vencer', resultado };
  if (t.estado === 'PENDING') {
    if (resultado === 'aprobar' && cobrar) t.estado = 'APPROVED';
    if (resultado === 'rechazar' || resultado === 'cancelar') t.estado = 'DECLINED';
  }
  return t;
}

const esc = (x: string) => x.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Página del banco para el desafío 3-D Secure (la sirve el banco, no MediReserva). */
app.get('/pasarela/desafio/:id', (req, res) => {
  const t = transacciones.get(req.params.id);
  if (!t?.desafio) return res.status(404).send('Desafío no encontrado');
  const retorno = String(req.query.retorno ?? '/');
  res.type('html').send(`<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Banco de pruebas · Confirma tu pago</title>
<style>body{font-family:system-ui,sans-serif;max-width:28rem;margin:2rem auto;padding:0 1rem;color:#1a1a1a}button{font-size:1rem;padding:.6rem 1rem;margin:.3rem .3rem 0 0;border-radius:6px;border:1px solid #1d4ed8;background:#1d4ed8;color:#fff}button.sec{background:#fff;color:#1d4ed8}</style></head>
<body><main><h1>Banco de pruebas</h1><p>Confirma el pago de ${t.monto.toLocaleString('es-CO')} COP con la tarjeta terminada en ${esc(t.ultimos4)}.</p>
<form method="post" action="${esc(t.id)}/accion"><input type="hidden" name="retorno" value="${esc(retorno)}">
<button name="resultado" value="aprobar">Aprobar</button><button class="sec" name="resultado" value="rechazar">Rechazar</button><button class="sec" name="resultado" value="cancelar">Cancelar</button></form></main></body></html>`);
});
app.post('/pasarela/desafio/:id/accion', (req, res) => {
  const t = transacciones.get(req.params.id);
  if (!t?.desafio) return res.status(404).send('Desafío no encontrado');
  resolverDesafio(t, req.body?.resultado);
  const retorno = String(req.body?.retorno ?? '/');
  res.redirect(303, retorno.startsWith('/') ? retorno : '/');
});

/** Reporte diario de la pasarela (cobros aprobados del día de operación), base de la conciliación de las 02:00. */
app.get('/pasarela/reporte', (req, res) => {
  if (controlPasarela.caida) return res.status(503).json({ error: 'no disponible' });
  const fecha = String(req.query.fecha ?? '');
  res.json(
    [...transacciones.values()]
      .filter((t) => t.fecha === fecha && t.estado === 'APPROVED')
      .map((t) => ({ id: t.id, referencia: t.referencia, estado: t.estado, monto: t.monto, ultimos4: t.ultimos4 })),
  );
});
/** Agrega una transacción al registro de la pasarela (por ejemplo, un cobro que MediReserva registró como rechazado). */
app.post('/control/pasarela/reporte', (req, res) => {
  const t: Transaccion = {
    id: `tx_${randomUUID()}`,
    referencia: String(req.body?.referencia),
    monto: Number(req.body?.monto ?? 0),
    ultimos4: String(req.body?.ultimos4 ?? '4242'),
    franquicia: 'VISA',
    estado: (req.body?.estado ?? 'APPROVED') as EstadoTx,
    creadaEn: ahora(),
    fecha: String(req.body?.fecha),
    llaveIdempotencia: `control-${randomUUID()}`,
    reembolsos: [],
  };
  transacciones.set(t.id, t);
  res.json(t);
});

// ---------------------------------------------------------------- EPS
type ModoEps = 'activa' | 'inactiva' | 'sin_cobertura' | 'timeout' | 'caida';
const eps = {
  modo: 'activa' as ModoEps,
  porDocumento: {} as Record<string, ModoEps>,
  demoraMs: 0,
  consultas: [] as unknown[],
  validaciones: [] as unknown[],
  anulaciones: [] as unknown[],
};
const epsNoResponde = async (res: Response) => {
  await dormir(Number(process.env.DEMORA_TIMEOUT_MS ?? 15000));
  res.status(504).json({ error: 'timeout' });
};
const autorizaciones: Record<string, { vigenteHasta: string; documento?: string }> = {
  'AUT-2026-778899': { vigenteHasta: '2026-12-31' },
  'AUT-2025-000111': { vigenteHasta: '2025-12-31' },
  'AUT-2026-55871': { vigenteHasta: '2027-03-31' },
};
app.post('/eps/cobertura', async (req, res) => {
  const { documento, tipo, eps: nombreEps, especialidad } = req.body ?? {};
  eps.consultas.push({ documento, tipo, eps: nombreEps, especialidad, en: ahora() });
  const m = eps.porDocumento[documento] ?? eps.modo;
  if (m === 'timeout') return epsNoResponde(res);
  if (eps.demoraMs) await dormir(eps.demoraMs);
  if (m === 'caida') return res.status(503).json({ error: 'no disponible' });
  res.json({ afiliado: m !== 'inactiva', activo: m === 'activa' || m === 'sin_cobertura', cubre: m === 'activa' });
});
app.post('/eps/autorizaciones/validar', async (req, res) => {
  eps.validaciones.push({ ...req.body, en: ahora() });
  if (eps.modo === 'timeout') return epsNoResponde(res);
  if (eps.modo === 'caida') return res.status(503).json({ error: 'no disponible' });
  const a = autorizaciones[req.body?.numero];
  const fecha = req.body?.fecha ?? '';
  res.json({ valida: !!a && fecha <= a.vigenteHasta });
});
app.post('/eps/autorizaciones/anular', async (req, res) => {
  eps.anulaciones.push({ ...req.body, en: ahora() });
  if (eps.modo === 'timeout' || eps.modo === 'caida') return res.status(503).json({ error: 'no disponible' });
  res.json({ anulada: true });
});
app.post('/control/eps', (req, res) => {
  if (req.body?.modo) eps.modo = req.body.modo;
  if (req.body?.documento) eps.porDocumento[req.body.documento] = req.body.modoDocumento;
  if (req.body?.demoraMs !== undefined) eps.demoraMs = Number(req.body.demoraMs) || 0;
  res.json(eps);
});
app.get('/control/eps', (_req, res) => res.json(eps));

// ---------------------------------------------------------------- Control general
app.post('/control/reiniciar', (_req, res) => {
  modos.sms = modos.voz = modos.whatsapp = 'ok';
  mensajes.sms = [];
  mensajes.voz = [];
  mensajes.whatsapp = [];
  transacciones.clear();
  porLlave.clear();
  tokens.clear();
  webhooksEnviados.length = 0;
  Object.assign(controlPasarela, { demoraMs: 0, caida: false, sinRespuesta: false, pendiente: false, reembolsoFalla: false, creadas: 0, consultas: [] });
  Object.assign(eps, { modo: 'activa', porDocumento: {}, demoraMs: 0, consultas: [], validaciones: [], anulaciones: [] });
  res.json({ reiniciado: true });
});

app.get('/salud', (_req, res) => res.json({ estado: 'ok' }));

app.listen(PUERTO, '0.0.0.0', () => console.log(JSON.stringify({ evento: 'simuladores_listos', puerto: PUERTO })));
