'use client';
import { useEffect, useState } from 'react';
import { T } from '@medireserva/mensajes';
import { api, irALogin } from '@/lib/api';
import { Aviso, Campo } from '@/componentes/ui';

export default function ConfigurarMfa() {
  const [secreto, setSecreto] = useState('');
  const [codigo, setCodigo] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    api.post('/mfa/configurar').then((r) => {
      if (r.status === 401) return irALogin();
      if (r.ok) setSecreto(r.body.secreto);
      else if (r.body?.codigo === 'MFA_ACTIVA') window.location.assign('/agenda');
      else setError(r.body?.mensaje);
    });
  }, []);
  const activar = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await api.post('/mfa/activar', { codigo });
    if (r.ok) window.location.assign(r.body?.siguiente ?? '/agenda');
    else setError(r.body?.mensaje);
  };
  return (
    <>
      <h1>Configura la verificación en dos pasos</h1>
      <Aviso tipo="info">{T.mfaConfigurar}</Aviso>
      <Aviso>{error}</Aviso>
      {secreto && (
        <form onSubmit={activar}>
          <p>Agrega esta clave en tu aplicación de autenticación (Google Authenticator, Microsoft Authenticator u otra):</p>
          <p className="secreto" data-testid="secreto-mfa">
            {secreto}
          </p>
          <Campo id="codigo" etiqueta="Código de 6 dígitos" valor={codigo} onCambio={setCodigo} inputMode="numeric" autoComplete="one-time-code" />
          <button type="submit">Activar</button>
        </form>
      )}
    </>
  );
}
