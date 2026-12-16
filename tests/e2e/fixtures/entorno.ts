/**
 * Fixtures del entorno de QA: reloj simulado, simuladores, Mailpit, BD (solo verificación), axe y sesiones por rol.
 * Todo usa endpoints /qa y datos semilla; no hay credenciales reales.
 */
import { test as base, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import pg from 'pg';

export const API = process.env.API_URL ?? 'http://localhost:4000';
export const SIM = process.env.SIMULADORES_URL ?? 'http://localhost:4100';
export const MAILPIT = process.env.MAILPIT_URL ?? 'http://localhost:8025';
const DB = process.env.DATABASE_URL_ADMIN ?? 'postgres://medireserva:medireserva@localhost:5432/medireserva';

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

export async function apiQa(metodo: string, ruta: string, cuerpo?: unknown, token?: string, ip = '181.70.0.1') {
  const headers: Record<string, string> = { 'x-forwarded-for': ip };
  if (cuerpo !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const r = await fetch(API + ruta, { method: metodo, headers, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  const t = await r.text();
  let body: any = t;
  try {
    body = t ? JSON.parse(t) : undefined;
  } catch {
    /* texto */
  }
  return { status: r.status, body };
}

export const qa = {
  reiniciar: async () => expect((await apiQa('POST', '/qa/reiniciar')).status).toBe(200),
  reloj: async (fijar: string) => expect((await apiQa('POST', '/qa/reloj', { fijar })).status).toBe(200),
  avanzar: async (s: number) => expect((await apiQa('POST', '/qa/reloj', { avanzarSegundos: s })).status).toBe(200),
  procesar: async () => apiQa('POST', '/qa/trabajos/procesar'),
  eliminarUsuario: async (correo: string) => apiQa('POST', '/qa/eliminar-usuario', { correo }),
  totp: async (correo: string): Promise<string> => (await apiQa('GET', `/qa/totp/${encodeURIComponent(correo)}`)).body.codigo,
  breaker: async (nombre: string, abrir: boolean) => apiQa('POST', '/qa/breaker', { nombre, abrir }),
  /** Sesión por API (para preparar datos); devuelve el token. */
  sesionApi: async (correo: string, clave = CLAVES[correo], ip = '181.70.0.2'): Promise<string> => {
    const r = await apiQa('POST', '/sesion', { correo, clave }, undefined, ip);
    if (r.body?.paso === 'totp') {
      const t = await apiQa('POST', '/sesion/totp', { desafio: r.body.desafio, codigo: await qa.totp(correo) }, undefined, ip);
      return t.body.token;
    }
    return r.body.token;
  },
};

let pool: pg.Pool | undefined;
export async function sql<T = any>(texto: string, valores: unknown[] = []): Promise<T[]> {
  pool ??= new pg.Pool({ connectionString: DB, max: 2 });
  return (await pool.query(texto, valores)).rows as T[];
}

export async function mensajes(canal: 'sms' | 'voz', numero?: string): Promise<{ numero: string; codigo?: string; resultado: string }[]> {
  return (await (await fetch(`${SIM}/control/${canal}/mensajes${numero ? `?numero=${encodeURIComponent(numero)}` : ''}`)).json()) as any;
}

/** Correos de una dirección (más antiguo primero). Espera hasta 5 s a que Mailpit indexe al menos `minimo`. */
export async function correos(para: string, minimo = 1): Promise<{ Subject: string; Text: string }[]> {
  await qa.procesar();
  let j: { messages: { ID: string; Subject: string }[] } = { messages: [] };
  for (let i = 0; i < 25; i++) {
    j = (await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${para}"`)}`)).json()) as typeof j;
    if ((j.messages?.length ?? 0) >= minimo) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  const out = [];
  for (const m of j.messages ?? []) {
    const d = (await (await fetch(`${MAILPIT}/api/v1/message/${m.ID}`)).json()) as { Text: string };
    out.push({ Subject: m.Subject, Text: d.Text });
  }
  return out.reverse();
}
export function enlace(texto: string, ruta: string): string {
  const m = new RegExp(`https?://[^\\s]*(${ruta.replace(/[/?]/g, (c) => '\\' + c)}[^\\s]*)`).exec(texto);
  if (!m) throw new Error(`Sin enlace ${ruta} en el correo`);
  return m[1];
}

/** Revisión de accesibilidad WCAG 2.1 AA: falla con violaciones serias o críticas (RNF-012). */
export async function revisarAxe(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const graves = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(graves.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`)).toEqual([]);
}

/** Inicio de sesión por la interfaz, con el paso TOTP para el personal interno. */
export async function iniciarSesion(page: Page, correo: string, clave = CLAVES[correo]) {
  await page.goto('/login');
  await page.getByLabel('Correo electrónico').fill(correo);
  await page.getByLabel('Contraseña').fill(clave);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  if (correo.endsWith('@clinica.com')) {
    const campo = page.getByLabel('Código de tu aplicación de autenticación');
    await campo.waitFor();
    await campo.fill(await qa.totp(correo));
    await page.getByRole('button', { name: 'Verificar código' }).click();
  }
  // Espera a que la sesión quede creada (cookie) y la página salga del login
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}

export const test = base.extend<{ entorno: void; evidencia: void }>({
  evidencia: [
    async ({ page }, use, info) => {
      await use();
      const captura = await page.screenshot({ fullPage: true }).catch(() => null);
      if (captura) await info.attach('captura-final', { body: captura, contentType: 'image/png' });
    },
    { auto: true },
  ],
  entorno: [
    async ({}, use) => {
      await qa.reiniciar();
      await use();
    },
    { auto: true },
  ],
});
export { expect };
