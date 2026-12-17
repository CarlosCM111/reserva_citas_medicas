/**
 * Cliente de pruebas de API contra el stack de Docker Compose.
 * Variables: API_URL, SIMULADORES_URL, MAILPIT_URL, DATABASE_URL_ADMIN.
 * Toda la preparación usa endpoints /qa (solo en QA) y datos semilla: no hay credenciales reales.
 */
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { expect } from 'vitest';

export const API = process.env.API_URL ?? 'http://localhost:4000';
export const SIM = process.env.SIMULADORES_URL ?? 'http://localhost:4100';
export const MAILPIT = process.env.MAILPIT_URL ?? 'http://localhost:8025';
const DB_URL = process.env.DATABASE_URL_ADMIN ?? 'postgres://medireserva:medireserva@localhost:5432/medireserva';

export interface Respuesta<T = any> {
  status: number;
  body: T;
  headers: Headers;
  ms: number;
}

export interface Opciones {
  token?: string;
  ip?: string;
  headers?: Record<string, string>;
}

let ipContador = 0;
/** IP pública distinta por prueba, para que los límites por IP no se crucen entre casos. */
export function ipNueva(): string {
  ipContador++;
  return `181.${50 + (ipContador >> 16)}.${(ipContador >> 8) & 255}.${ipContador & 255}`;
}

export async function api<T = any>(metodo: string, ruta: string, cuerpo?: unknown, o: Opciones = {}): Promise<Respuesta<T>> {
  const headers: Record<string, string> = { 'x-forwarded-for': o.ip ?? '181.40.0.1', ...(o.headers ?? {}) };
  if (cuerpo !== undefined) headers['content-type'] = 'application/json';
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  const t0 = performance.now();
  const r = await fetch(API + ruta, { method: metodo, headers, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  const texto = await r.text();
  let body: any = texto;
  try {
    body = texto ? JSON.parse(texto) : undefined;
  } catch {
    /* texto plano */
  }
  const ms = performance.now() - t0;
  if (process.env.EVIDENCIA) registrarTrafico(metodo, ruta, cuerpo, r.status, body, ms, !!o.token);
  return { status: r.status, body, headers: r.headers, ms };
}

/** Fase 5: guarda cada petición y respuesta de la prueba en curso, con secretos enmascarados. */
const SENSIBLES = /^(clave|clave_?nueva|claveActual|password|contrasena|token|codigo|cvv|cvc|numero|pan|tarjeta|desafio|secreto|autorizacion)$/i;
function enmascarar(v: unknown, prof = 0): unknown {
  if (prof > 6 || v === null || typeof v !== 'object') return typeof v === 'string' && v.length > 400 ? v.slice(0, 400) + '…' : v;
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => enmascarar(x, prof + 1));
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, SENSIBLES.test(k) && x != null && !(k === 'codigo' && typeof x === 'string' && !/^\d{4,8}$/.test(x)) ? '***' : enmascarar(x, prof + 1)]));
}
function registrarTrafico(metodo: string, ruta: string, cuerpo: unknown, status: number, body: unknown, ms: number, conToken: boolean) {
  const prueba = expect.getState().currentTestName ?? '(preparación)';
  const dir = path.join(__dirname, '..', 'resultados');
  fs.mkdirSync(dir, { recursive: true });
  const rutaSegura = ruta.replace(/(token|codigo)=[^&]+/gi, '$1=***');
  fs.appendFileSync(
    path.join(dir, 'trafico-api.jsonl'),
    JSON.stringify({ prueba, metodo, ruta: rutaSegura, autorizacion: conToken ? 'Bearer ***' : null, peticion: enmascarar(cuerpo), status, respuesta: enmascarar(body), ms: Math.round(ms) }) + '\n',
  );
}

export const get = <T = any>(ruta: string, o?: Opciones) => api<T>('GET', ruta, undefined, o);
export const post = <T = any>(ruta: string, b?: unknown, o?: Opciones) => api<T>('POST', ruta, b ?? {}, o);
export const put = <T = any>(ruta: string, b?: unknown, o?: Opciones) => api<T>('PUT', ruta, b ?? {}, o);
export const del = <T = any>(ruta: string, o?: Opciones) => api<T>('DELETE', ruta, undefined, o);

// ---------- Entorno de QA ----------
export async function reiniciar(): Promise<void> {
  // El reinicio vacía tablas que el worker puede estar usando: un bloqueo mutuo responde 409; se reintenta (infraestructura de prueba)
  let r = await post('/qa/reiniciar');
  for (let i = 0; i < 3 && r.status === 409; i++) {
    await new Promise((ok) => setTimeout(ok, 500));
    r = await post('/qa/reiniciar');
  }
  if (r.status !== 200) throw new Error(`reiniciar: ${r.status} ${JSON.stringify(r.body)}`);
}

/** Fija el reloj en hora de la sede ("2026-12-15T10:00:00") y dispara los trabajos vencidos. */
export async function fijarReloj(fijar: string): Promise<void> {
  const r = await post('/qa/reloj', { fijar });
  if (r.status !== 200) throw new Error(`reloj: ${r.status} ${JSON.stringify(r.body)}`);
}
export async function avanzar(segundos: number): Promise<void> {
  const r = await post('/qa/reloj', { avanzarSegundos: segundos });
  if (r.status !== 200) throw new Error(`reloj: ${r.status}`);
}
export async function procesarTrabajos(): Promise<number> {
  return (await post('/qa/trabajos/procesar')).body.trabajosEjecutados;
}
export async function eliminarUsuario(correo: string) {
  await post('/qa/eliminar-usuario', { correo });
}
export async function totp(correo: string): Promise<string> {
  return (await get(`/qa/totp/${encodeURIComponent(correo)}`)).body.codigo;
}

// ---------- Base de datos (solo lectura de verificación) ----------
let pool: pg.Pool | undefined;
export async function sql<T = any>(texto: string, valores: unknown[] = []): Promise<T[]> {
  pool ??= new pg.Pool({ connectionString: DB_URL, max: 3 });
  return (await pool.query(texto, valores)).rows as T[];
}
export async function cerrarBd() {
  await pool?.end();
  pool = undefined;
}

// ---------- Simuladores ----------
export async function mensajesCanal(canal: 'sms' | 'voz' | 'whatsapp', numero?: string): Promise<{ numero: string; texto: string; codigo?: string; resultado: string }[]> {
  const r = await fetch(`${SIM}/control/${canal}/mensajes${numero ? `?numero=${encodeURIComponent(numero)}` : ''}`);
  return (await r.json()) as any;
}
export async function modoCanal(canal: 'sms' | 'voz' | 'whatsapp', modo: 'ok' | 'caida' | 'timeout') {
  await fetch(`${SIM}/control/${canal}/modo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ modo }) });
}

// ---------- Mailpit ----------
export interface Correo {
  ID: string;
  Subject: string;
  To: { Address: string }[];
}
export async function correosPara(direccion: string, minimo = 0): Promise<(Correo & { Text: string })[]> {
  await procesarTrabajos();
  let j: { messages: Correo[] } = { messages: [] };
  // Mailpit indexa con un pequeño retraso: se espera hasta 5 s a tener al menos `minimo` correos
  for (let i = 0; i < 25; i++) {
    const r = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${direccion}"`)}&limit=200`);
    j = (await r.json()) as { messages: Correo[] };
    if ((j.messages?.length ?? 0) >= minimo) break;
    await new Promise((x) => setTimeout(x, 200));
  }
  const out: (Correo & { Text: string })[] = [];
  for (const m of j.messages ?? []) {
    const d = (await (await fetch(`${MAILPIT}/api/v1/message/${m.ID}`)).json()) as { Text: string };
    out.push({ ...m, Text: d.Text });
  }
  return out.reverse(); // más antiguo primero
}
/** Extrae el token del último enlace del correo (…?token=XYZ o …/ruta/XYZ). */
export function tokenDe(texto: string, ruta: string): string {
  const re = new RegExp(`${ruta.replace(/[/?]/g, (c) => '\\' + c)}[=/]?([A-Za-z0-9_-]{20,})`);
  const m = re.exec(texto);
  if (!m) throw new Error(`Sin enlace ${ruta} en: ${texto}`);
  return m[1];
}

// ---------- Personas ----------
export const CLAVES: Record<string, string> = {
  'laura@clinica.com': 'Laura2026Seg',
  'pedro@clinica.com': 'Pedro2026Seg',
  'adm.norte@clinica.com': 'Norte2026Seg',
  'rec.norte@clinica.com': 'Recep2026Seg',
  'dr.nunez@clinica.com': 'Nunez2026Seg',
  'dra.ortiz@clinica.com': 'Ortiz2026Seg',
  'ana@correo.com': 'Medi2026Seg',
  'luis@correo.com': 'Luis2026Seg',
  'marta@correo.com': 'Marta2026Seg',
  'rosa@correo.com': 'Rosa2026Seg',
};

/** Inicia sesión (con TOTP para el personal interno) y devuelve el token de sesión. */
export async function sesion(correo: string, o: Opciones = {}): Promise<string> {
  const r = await post('/sesion', { correo, clave: CLAVES[correo] }, o);
  if (r.status !== 200) throw new Error(`sesion ${correo}: ${r.status} ${JSON.stringify(r.body)}`);
  if (r.body.paso === 'totp') {
    const t = await post('/sesion/totp', { desafio: r.body.desafio, codigo: await totp(correo) }, o);
    if (t.status !== 200) throw new Error(`totp ${correo}: ${t.status} ${JSON.stringify(t.body)}`);
    return t.body.token;
  }
  return r.body.token;
}

export function registroValido(extra: Record<string, unknown> = {}) {
  return {
    tipoDocumento: 'CC',
    documento: '1020304050',
    nombres: 'Ana',
    apellidos: 'Pérez',
    nacimiento: '1990-05-10',
    correo: 'ana@correo.com',
    celular: '+57 300 123 4567',
    clave: 'Medi2026Seg',
    aceptaPolitica: true,
    versionPolitica: '2026-12',
    ...extra,
  };
}

export function p95(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1)];
}

/** Tiempo medido en el servidor (S-99): cabecera Server-Timing o campo tiempoServidorMs. */
export function tiempoServidor(r: Respuesta): number {
  const h = r.headers.get('server-timing');
  const m = h ? /dur=([\d.]+)/.exec(h) : null;
  if (m) return Number(m[1]);
  if (typeof r.body?.tiempoServidorMs === 'number') return r.body.tiempoServidorMs;
  throw new Error('Respuesta sin tiempo de servidor');
}

export const login = (correo: string, clave: string, o: Opciones & { captcha?: string } = {}) =>
  post('/sesion', { correo, clave, ...(o.captcha ? { captcha: o.captcha } : {}) }, o);

/**
 * Crea pacientes de prueba directamente en la BD de QA (correo verificado, celular pendiente)
 * con una sesión lista; devuelve los tokens. Evita 1.000 hashes Argon2 en casos de volumen.
 */
export async function pacientesDePrueba(prefijo: string, celulares: string[]): Promise<string[]> {
  const tokens = celulares.map((_, i) => `prueba-${prefijo}-${i}-${'x'.repeat(24)}`);
  await sql(
    `WITH datos AS (
       SELECT gen_random_uuid() AS id, i, cel, tok FROM unnest($1::text[], $2::text[]) WITH ORDINALITY AS t(cel, tok, i)
     ), u AS (
       INSERT INTO usuario (id, tipo_doc, documento_canonico, documento_original, nombres, apellidos, nacimiento, correo, correo_verificado,
                            celular_e164, estado_celular, hash_clave, rol, creado_en)
       SELECT d.id, 'CC', $3 || d.i, $3 || d.i, 'Prueba', 'Volumen', '1990-01-01', $3 || d.i || '@correo.com', true,
              d.cel, 'pendiente', (SELECT hash_clave FROM usuario WHERE correo = 'ana@correo.com'), 'paciente', now()
       FROM datos d RETURNING id, correo
     )
     INSERT INTO sesion (id, token_hash, usuario_id, creada_en, ultimo_uso, mfa_ok, ip)
     SELECT gen_random_uuid(), encode(sha256(convert_to(d.tok, 'UTF8')), 'hex'), d.id, r.ahora, r.ahora, true, '181.1.1.1'
     FROM datos d, LATERAL (SELECT (SELECT base_simulada FROM reloj_qa WHERE id = 1) AS ahora) r`,
    [celulares, tokens, prefijo],
  );
  return tokens;
}

export interface Catalogo {
  sedes: { id: string; nombre: string; zona: string; activa: boolean }[];
  especialidades: { id: string; nombre: string; activa: boolean }[];
  medicos: { id: string; nombre: string; usuarioId: string | null; combinaciones: { especialidadId: string; sedeId: string }[] }[];
}
export async function catalogo(): Promise<Catalogo & { sede: (n: string) => string; esp: (n: string) => string; medico: (n: string) => string }> {
  const c = (await get<Catalogo>('/catalogo')).body;
  return {
    ...c,
    sede: (n) => c.sedes.find((s) => s.nombre === n)!.id,
    esp: (n) => c.especialidades.find((s) => s.nombre === n)!.id,
    medico: (n) => c.medicos.find((m) => m.nombre.includes(n))!.id,
  };
}
export const idUsuario = async (correo: string): Promise<string> => (await sql(`SELECT id FROM usuario WHERE correo = $1`, [correo]))[0].id;
export const auditoria = (where: string, valores: unknown[] = []) => sql(`SELECT * FROM auditoria WHERE ${where} ORDER BY utc`, valores);

// ---------- Incremento 2: turnos, retención y pasarela simulada ----------

/** Id de médico, sede y especialidad por nombre (coincidencia parcial del médico). */
export async function ids(medico: string, sede: string, especialidad: string) {
  const [m] = await sql(`SELECT id FROM medico WHERE nombre ILIKE $1`, [`%${medico}%`]);
  const [s] = await sql(`SELECT id FROM sede WHERE nombre = $1`, [sede]);
  const [e] = await sql(`SELECT id FROM especialidad WHERE nombre = $1`, [especialidad]);
  return { medicoId: m?.id as string, sedeId: s?.id as string, especialidadId: e?.id as string };
}

/**
 * Crea turnos Libres directamente en la BD de QA (hora de Bogotá, "2026-12-18T09:00").
 * Asegura la combinación médico-especialidad-sede. Devuelve los ids en el mismo orden.
 */
export async function crearTurnos(medico: string, sede: string, especialidad: string, inicios: string[], duracion = 20): Promise<string[]> {
  const x = await ids(medico, sede, especialidad);
  await sql(`INSERT INTO medico_especialidad_sede VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [x.medicoId, x.especialidadId, x.sedeId]);
  const filas = await sql<{ id: string }>(
    `INSERT INTO turno (id, medico_id, sede_id, especialidad_id, inicio, fin)
     SELECT gen_random_uuid(), $1, $2, $3, (i::timestamp AT TIME ZONE 'America/Bogota'), (i::timestamp AT TIME ZONE 'America/Bogota') + make_interval(mins => $5)
     FROM unnest($4::text[]) WITH ORDINALITY AS u(i, n) ORDER BY n RETURNING id`,
    [x.medicoId, x.sedeId, x.especialidadId, inicios, duracion],
  );
  return filas.map((f) => f.id);
}

/** Turnos cada `paso` minutos entre dos horas de un día. */
export function horas(fecha: string, desde: string, hasta: string, paso = 20): string[] {
  const [h1, m1] = desde.split(':').map(Number);
  const [h2, m2] = hasta.split(':').map(Number);
  const r: string[] = [];
  for (let t = h1 * 60 + m1; t < h2 * 60 + m2; t += paso) r.push(`${fecha}T${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`);
  return r;
}

export async function crearMedico(nombre: string, sede: string, especialidad: string): Promise<string> {
  const [m] = await sql(`INSERT INTO medico (id, nombre) VALUES (gen_random_uuid(), $1) RETURNING id`, [nombre]);
  const x = await ids(nombre, sede, especialidad);
  await sql(`INSERT INTO medico_especialidad_sede VALUES ($1,$2,$3)`, [m.id, x.especialidadId, x.sedeId]);
  return m.id;
}

export async function crearEspecialidad(nombre: string, tarifas: { sede: string; valor: number }[] = []) {
  const [e] = await sql(`INSERT INTO especialidad (id, nombre) VALUES (gen_random_uuid(), $1) RETURNING id`, [nombre]);
  for (const t of tarifas) await sql(`INSERT INTO tarifa (id, especialidad_id, sede_id, valor, vigente_desde) SELECT gen_random_uuid(), $1, id, $2, '2026-01-01' FROM sede WHERE nombre = $3`, [e.id, t.valor, t.sede]);
  return e.id as string;
}

export const TARJETA = { aprobada: '4111111111111111', fondos: '4000000000009995', tresDS: '4000000000003220' };

export async function tokenTarjeta(numero: string): Promise<string> {
  const r = await fetch(`${SIM}/pasarela/tokens`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ numero }) });
  return ((await r.json()) as { token: string }).token;
}
async function simPost(ruta: string, cuerpo: unknown = {}) {
  const r = await fetch(`${SIM}${ruta}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cuerpo) });
  return r.json() as Promise<any>;
}
export const pasarela = {
  control: (c: { demoraMs?: number; caida?: boolean; sinRespuesta?: boolean; pendiente?: boolean; reembolsoFalla?: boolean }) => simPost('/control/pasarela', c),
  desafio: (txId: string, resultado: 'aprobar' | 'rechazar' | 'cancelar' | 'vencer', cobrar = true) => simPost(`/control/pasarela/desafio/${txId}`, { resultado, cobrar }),
  forzar: (txId: string, c: { estado?: string; webhook?: boolean; marcaTiempo?: number }) => simPost(`/control/pasarela/transacciones/${txId}`, c),
  agregarReporte: (c: { referencia: string; monto: number; fecha: string; estado?: string }) => simPost('/control/pasarela/reporte', c),
  async transacciones(): Promise<any[]> {
    return (await fetch(`${SIM}/control/pasarela/transacciones`)).json() as Promise<any[]>;
  },
  async estado(): Promise<any> {
    return simPost('/control/pasarela', {});
  },
};

export const retener = (token: string, turnoId: string) => post('/retenciones', { turnoId }, { token });
export async function pagar(token: string, retencionId: string, numero = TARJETA.aprobada, llave?: string, extra: Record<string, unknown> = {}) {
  return post(`/retenciones/${retencionId}/pagos`, { token: await tokenTarjeta(numero), ...(llave ? { llave } : {}), ...extra }, { token });
}
/** Marca de tiempo (segundos) de la hora simulada actual más un desfase. */
export async function marcaSimulada(desfaseSeg = 0): Promise<number> {
  const r = await get('/qa/reloj');
  return Math.floor(new Date(r.body.utc ?? r.body.ahora ?? r.body.iso).getTime() / 1000) + desfaseSeg;
}

/** Guarda parámetros como Administrador general (HU-2.5). */
export async function cambiarParametros(cambios: Record<string, number | number[]>) {
  const laura = await sesion('laura@clinica.com');
  const v = (await get('/parametros', { token: laura })).body.version;
  const r = await put('/parametros', { version: v, cambios }, { token: laura });
  if (r.status !== 200) throw new Error(`parametros: ${r.status} ${JSON.stringify(r.body)}`);
  return r;
}

// ---------------------------------------------------------------- Incremento 3: EPS, cancelación y reprogramación

export const simEps = {
  control: (c: { modo?: 'activa' | 'inactiva' | 'sin_cobertura' | 'timeout' | 'caida'; documento?: string; modoDocumento?: string; demoraMs?: number }) => simPost('/control/eps', c),
  async estado(): Promise<{ consultas: any[]; validaciones: any[]; anulaciones: any[] }> {
    return (await fetch(`${SIM}/control/eps`)).json() as Promise<any>;
  },
};

/** Abre o cierra un circuit breaker (por ejemplo "pasarela" o "eps:EPS Andina"). */
export const breaker = (nombre: string, abrir: boolean, minutos = 60) => post('/qa/breaker', { nombre, abrir, minutos });

/** Retiene y paga un turno: devuelve la cita confirmada. */
export async function citaPagada(token: string, turnoId: string, numero = TARJETA.aprobada) {
  const r = await retener(token, turnoId);
  if (r.status !== 201) throw new Error(`retener: ${r.status} ${JSON.stringify(r.body)}`);
  const p = await pagar(token, r.body.id, numero);
  if (p.body.estado !== 'Aprobado') throw new Error(`pagar: ${p.status} ${JSON.stringify(p.body)}`);
  const [c] = await sql(`SELECT id, codigo FROM cita WHERE retencion_id = $1`, [r.body.id]);
  return { citaId: c.id as string, codigo: c.codigo as string, retencionId: r.body.id as string, pagoId: p.body.id as string };
}

/** Cita EPS confirmada: retiene, valida con la EPS (opcionalmente con autorización) y paga el copago o confirma con copago 0. */
export async function citaEps(token: string, turnoId: string, autorizacion?: string) {
  const r = await retener(token, turnoId);
  const v = await post(`/retenciones/${r.body.id}/eps`, autorizacion ? { autorizacion } : {}, { token });
  if (v.status !== 200 || v.body.cobertura === 'particular') throw new Error(`eps: ${v.status} ${JSON.stringify(v.body)}`);
  if (v.body.monto === 0) await post(`/retenciones/${r.body.id}/confirmar`, {}, { token });
  else await pagar(token, r.body.id);
  const [c] = await sql(`SELECT id, codigo, monto FROM cita WHERE retencion_id = $1`, [r.body.id]);
  return { citaId: c.id as string, codigo: c.codigo as string, monto: c.monto as number, retencionId: r.body.id as string };
}

/** Convenio por SQL (tipo porcentaje o fijo) para la EPS y especialidad dadas; reemplaza los existentes. */
export async function fijarConvenio(epsNombre: string, especialidad: string, c: { tipo?: 'porcentaje' | 'fijo'; valor: number; cubierta?: boolean; autorizacion?: boolean }) {
  await sql(
    `DELETE FROM convenio_eps WHERE eps_id = (SELECT id FROM eps WHERE nombre = $1) AND especialidad_id = (SELECT id FROM especialidad WHERE nombre = $2)`,
    [epsNombre, especialidad],
  );
  await sql(
    `INSERT INTO convenio_eps (id, eps_id, especialidad_id, sede_id, cubierta, tipo, valor, requiere_autorizacion, vigente_desde, creado_en)
     SELECT gen_random_uuid(), e.id, es.id, NULL, $3, $4, $5, $6, '2026-01-01', now() FROM eps e, especialidad es WHERE e.nombre = $1 AND es.nombre = $2`,
    [epsNombre, especialidad, c.cubierta ?? true, c.tipo ?? 'porcentaje', c.valor, !!c.autorizacion],
  );
}

export const estadoTurno = async (id: string) => (await sql(`SELECT estado FROM turno WHERE id = $1`, [id]))[0].estado as string;

// ---------------------------------------------------------------- V7: lectura de PDF y búsqueda

/**
 * Texto de un PDF generado con pdf-lib y fuentes estándar: infla los flujos y decodifica las
 * cadenas hexadecimales de los operadores Tj (WinAnsi). Suficiente para verificar el comprobante.
 */
export async function textoPdf(pdf: Buffer): Promise<string> {
  const { inflateSync } = await import('node:zlib');
  const bruto = pdf.toString('latin1');
  const partes: string[] = [];
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(bruto))) {
    const ini = m.index + m[0].length;
    const fin = bruto.indexOf('endstream', ini);
    if (fin < 0) break;
    const datos = Buffer.from(bruto.slice(ini, fin), 'latin1');
    let contenido: string;
    try {
      contenido = inflateSync(datos).toString('latin1');
    } catch {
      contenido = datos.toString('latin1');
    }
    for (const h of contenido.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)) {
      const bytes = Buffer.from(h[1], 'hex');
      partes.push(new TextDecoder('windows-1252').decode(bytes));
    }
    for (const t of contenido.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj/g)) partes.push(t[1].replace(/\\(.)/g, '$1'));
  }
  return partes.join('\n');
}

/** Descarga el PDF del comprobante de una cita. */
export async function comprobantePdf(token: string, citaId: string): Promise<Buffer> {
  const r = await fetch(`${API}/citas/${citaId}/comprobante`, { headers: { authorization: `Bearer ${token}`, 'x-forwarded-for': '181.40.0.1' } });
  if (r.status !== 200) throw new Error(`comprobante: ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}
