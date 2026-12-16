/**
 * Banco y campos alojados de la pasarela en QA: el navegador habla con el simulador a través de esta ruta,
 * así la tarjeta nunca pasa por la API de MediReserva (S-08, SAQ A). Solo existe si SIMULADORES_URL está
 * definida (entorno de QA); con la pasarela real, los campos alojados y el desafío los sirve la pasarela.
 */
import type { NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';

async function proxy(req: NextRequest, ctx: { params: Promise<{ ruta: string[] }> }) {
  const base = process.env.SIMULADORES_URL;
  const { ruta } = await ctx.params;
  if (!base || ruta[0] !== 'pasarela' || !['tokens', 'desafio'].includes(ruta[1] ?? '')) return new Response('No encontrado', { status: 404 });
  const url = `${base}/${ruta.map(encodeURIComponent).join('/')}${req.nextUrl.search}`;
  const headers = new Headers();
  const tipo = req.headers.get('content-type');
  if (tipo) headers.set('content-type', tipo);
  const cuerpo = req.method === 'GET' ? undefined : await req.text();
  const r = await fetch(url, { method: req.method, headers, body: cuerpo, redirect: 'manual', cache: 'no-store' });
  const out = new Headers();
  for (const k of ['content-type', 'location']) {
    const v = r.headers.get(k);
    if (v) out.set(k, v);
  }
  return new Response(r.status >= 300 && r.status < 400 ? null : await r.arrayBuffer(), { status: r.status, headers: out });
}

export { proxy as GET, proxy as POST };
