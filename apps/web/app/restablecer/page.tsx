'use client';
import { useEffect, useState } from 'react';
import { T } from '@medireserva/mensajes';
import { api, parametro } from '@/lib/api';
import { Aviso, Campo } from '@/componentes/ui';

export default function Restablecer() {
  const [token, setToken] = useState('');
  const [valido, setValido] = useState<boolean | null>(null);
  const [clave, setClave] = useState('');
  const [error, setError] = useState('');
  const [listo, setListo] = useState('');
  useEffect(() => {
    const t = parametro('token') ?? '';
    setToken(t);
    api.get(`/recuperacion/${encodeURIComponent(t)}`).then((r) => {
      setValido(r.ok);
      if (!r.ok) setError(r.body?.mensaje ?? T.enlaceInvalido);
    });
  }, []);
  const guardar = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await api.post(`/recuperacion/${encodeURIComponent(token)}`, { clave });
    if (r.ok) {
      setListo(r.body?.mensaje ?? T.claveActualizada);
      setValido(false);
      setError('');
    } else setError(r.body?.mensaje);
  };
  return (
    <>
      <h1>Nueva contraseña</h1>
      <Aviso>{error}</Aviso>
      <Aviso tipo="ok">{listo}</Aviso>
      {listo && <a href="/login">Iniciar sesión</a>}
      {valido && (
        <form onSubmit={guardar}>
          <Campo id="clave" etiqueta="Nueva contraseña" tipo="password" valor={clave} onCambio={setClave} autoComplete="new-password" ayuda="Mínimo 10 caracteres, con al menos una letra y un número" />
          <button type="submit">Guardar contraseña</button>
        </form>
      )}
    </>
  );
}
