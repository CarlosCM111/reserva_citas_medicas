'use client';
import { useEffect, useState } from 'react';
/** Cliente del navegador: todas las llamadas pasan por /api (proxy de la misma origen). */
export interface Resp<T = any> {
  ok: boolean;
  status: number;
  body: T;
}

export async function llamar<T = any>(metodo: string, ruta: string, cuerpo?: unknown): Promise<Resp<T>> {
  const r = await fetch(`/api${ruta}`, {
    method: metodo,
    headers: cuerpo === undefined ? {} : { 'content-type': 'application/json' },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    credentials: 'same-origin',
    cache: 'no-store',
  });
  let body: any = null;
  try {
    body = await r.json();
  } catch {
    body = null;
  }
  return { ok: r.ok, status: r.status, body };
}

export const api = {
  get: <T = any>(r: string) => llamar<T>('GET', r),
  post: <T = any>(r: string, b: unknown = {}) => llamar<T>('POST', r, b),
  put: <T = any>(r: string, b: unknown = {}) => llamar<T>('PUT', r, b),
  del: <T = any>(r: string) => llamar<T>('DELETE', r),
};

export function parametro(nombre: string): string | null {
  if (typeof window === 'undefined') return null;
  return new URLSearchParams(window.location.search).get(nombre);
}

/** Lleva al login guardando la ruta de regreso (TC-1.2-07). */
export function irALogin() {
  const volver = window.location.pathname + window.location.search;
  window.location.assign(`/login?volver=${encodeURIComponent(volver)}`);
}

/** true cuando React ya hidrató la página: los formularios se habilitan en ese momento para no perder lo escrito. */
export function useHidratado() {
  const [h, setH] = useState(false);
  useEffect(() => setH(true), []);
  return h;
}
