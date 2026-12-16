'use client';
import { useEffect, useState } from 'react';
import { T } from '@medireserva/mensajes';
import { api, parametro } from '@/lib/api';
import { Aviso } from '@/componentes/ui';

export default function EnlaceMfa() {
  const [estado, setEstado] = useState<'cargando' | 'ok' | 'error'>('cargando');
  const [error, setError] = useState('');
  useEffect(() => {
    const t = parametro('token') ?? '';
    api.get(`/mfa/enlace/${encodeURIComponent(t)}`).then((r) => {
      setEstado(r.ok ? 'ok' : 'error');
      if (!r.ok) setError(r.body?.mensaje ?? T.enlaceInvalido);
    });
  }, []);
  return (
    <>
      <h1>Configura de nuevo tu verificación en dos pasos</h1>
      <Aviso>{error}</Aviso>
      {estado === 'ok' && (
        <p>
          Inicia sesión con tu contraseña y configura la verificación en dos pasos. <a href="/login">Iniciar sesión</a>
        </p>
      )}
    </>
  );
}
