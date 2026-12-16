/**
 * Proxy del navegador a la API (misma origen: cookie de sesión SameSite=Strict, sin CORS).
 * Lee API_URL en tiempo de ejecución para que la misma imagen sirva en QA y en producción.
 */
import type { NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';

const PASAN = ['content-type', 'cookie', 'authorization', 'x-forwarded-for', 'x-correlation-id', 'user-agent'];

async function proxy(req: NextRequest, ctx: { params: Promise<{ ruta: string[] }> }) {
  const { ruta } = await ctx.params;
  const base = process.env.API_URL ?? 'http://localhost:4000';
  const url = `${base}/${ruta.map(encodeURIComponent).join('/')}${req.nextUrl.search}`;
  const headers = new Headers();
  for (const h of PASAN) {
    const v = req.headers.get(h);
    if (v) headers.set(h, v);
  }
  const cuerpo = req.method === 'GET' || req.method === 'HEAD' ? undefined : await req.text();
  const r = await fetch(url, { method: req.method, headers, body: cuerpo, redirect: 'manual', cache: 'no-store' });
  const out = new Headers();
  for (const [k, v] of r.headers) {
    if (['content-length', 'connection', 'keep-alive', 'transfer-encoding', 'content-encoding'].includes(k)) continue;
    if (k === 'set-cookie') continue;
    out.set(k, v);
  }
  for (const c of r.headers.getSetCookie()) out.append('set-cookie', c);
  return new Response(await r.arrayBuffer(), { status: r.status, headers: out });
}

export { proxy as GET, proxy as POST, proxy as PUT, proxy as DELETE, proxy as PATCH };
