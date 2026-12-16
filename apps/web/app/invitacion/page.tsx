'use client';
import { useEffect, useState } from 'react';
import { api, parametro } from '@/lib/api';
import { Aviso, Campo } from '@/componentes/ui';

export default function Invitacion() {
  const [token, setToken] = useState('');
  const [valido, setValido] = useState<boolean | null>(null);
  const [clave, setClave] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    const t = parametro('token') ?? '';
    setToken(t);
    api.get(`/invitacion/${encodeURIComponent(t)}`).then((r) => {
      setValido(r.ok);
      if (!r.ok) setError(r.body?.mensaje);
    });
  }, []);
  const guardar = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await api.post(`/invitacion/${encodeURIComponent(token)}`, { clave });
    if (r.ok) window.location.assign('/login');
    else setError(r.body?.mensaje);
  };
  return (
    <>
      <h1>Activa tu cuenta</h1>
      <Aviso>{error}</Aviso>
      {valido && (
        <form onSubmit={guardar}>
          <Campo id="clave" etiqueta="Define tu contraseña" tipo="password" valor={clave} onCambio={setClave} autoComplete="new-password" />
          <button type="submit">Guardar contraseña</button>
        </form>
      )}
    </>
  );
}
