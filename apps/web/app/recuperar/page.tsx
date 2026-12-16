'use client';
import { useState } from 'react';
import { api } from '@/lib/api';
import { Aviso, Campo } from '@/componentes/ui';

export default function Recuperar() {
  const [correo, setCorreo] = useState('');
  const [mensaje, setMensaje] = useState('');
  const [error, setError] = useState('');
  const enviar = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await api.post('/recuperacion', { correo });
    if (r.ok) setMensaje(r.body.mensaje);
    else setError(r.body?.mensaje);
  };
  return (
    <>
      <h1>Recuperar contraseña</h1>
      <Aviso tipo="ok">{mensaje}</Aviso>
      <Aviso>{error}</Aviso>
      <form onSubmit={enviar}>
        <Campo id="correo" etiqueta="Correo electrónico" tipo="email" valor={correo} onCambio={setCorreo} autoComplete="email" />
        <button type="submit">Enviar enlace</button>
      </form>
    </>
  );
}
