'use client';
import { useEffect, useState } from 'react';
import { T } from '@medireserva/mensajes';
import { api, parametro } from '@/lib/api';
import { Aviso } from '@/componentes/ui';

export default function VerificarCorreo() {
  const [estado, setEstado] = useState<{ mensaje: string; vencido?: boolean; tipo: 'error' | 'ok' | 'info' }>({ mensaje: 'Verificando tu correo…', tipo: 'info' });
  const [token, setToken] = useState('');
  useEffect(() => {
    const t = parametro('token') ?? '';
    setToken(t);
    api.post('/verificar-correo', { token: t }).then((r) => {
      if (r.ok && r.body.resultado === 'verificado') return window.location.assign(r.body.siguiente ?? '/verificar-celular');
      if (r.ok) return setEstado({ mensaje: r.body.mensaje, tipo: 'info' });
      setEstado({ mensaje: r.body?.mensaje ?? T.enlaceInvalido, vencido: r.body?.codigo === 'ENLACE_VENCIDO', tipo: 'error' });
    });
  }, []);
  const reenviar = async () => {
    await api.post('/verificar-correo/reenviar', { token });
    setEstado({ mensaje: T.revisaCorreo, tipo: 'ok' });
  };
  return (
    <>
      <h1>Verificación de correo</h1>
      <Aviso tipo={estado.tipo}>{estado.mensaje}</Aviso>
      {estado.vencido && (
        <button type="button" onClick={reenviar}>
          {T.reenviarVerificacion}
        </button>
      )}
    </>
  );
}
