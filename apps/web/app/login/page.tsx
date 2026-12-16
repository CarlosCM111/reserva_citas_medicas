'use client';
import { useState } from 'react';
import { T, msg } from '@medireserva/mensajes';
import { api, parametro, useHidratado } from '@/lib/api';
import { Aviso, Campo, Captcha } from '@/componentes/ui';

export default function Login() {
  const hidratado = useHidratado();
  const [correo, setCorreo] = useState('');
  const [clave, setClave] = useState('');
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [pedirCaptcha, setPedirCaptcha] = useState(false);
  const [desafio, setDesafio] = useState<string | null>(null);
  const [totp, setTotp] = useState('');
  const [error, setError] = useState('');
  const [reenviar, setReenviar] = useState(false);
  const [info, setInfo] = useState('');

  const destino = (siguiente: string) => {
    const volver = parametro('volver');
    window.location.assign(volver && volver.startsWith('/') && !volver.startsWith('//') ? volver : siguiente);
  };

  const ingresar = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setInfo('');
    const r = await api.post('/sesion', { correo, clave, ...(captcha ? { captcha } : {}) });
    setCaptcha(null);
    if (r.ok) {
      setPedirCaptcha(false);
      if (r.body.paso === 'totp') return setDesafio(r.body.desafio);
      if (r.body.paso === 'configurar_mfa') return window.location.assign('/mfa/configurar');
      return r.body.siguiente === '/verificar-celular' ? window.location.assign('/verificar-celular') : destino(r.body.siguiente);
    }
    if (r.body?.codigo === 'CAPTCHA_REQUERIDO') setPedirCaptcha(true);
    setReenviar(r.body?.codigo === 'CORREO_NO_VERIFICADO');
    setError(r.body?.mensaje ?? T.credencialesIncorrectas);
    if (r.status === 401) {
      // Tras el 3.er fallo el siguiente intento exige CAPTCHA (S-102)
    }
  };

  const verificarTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await api.post('/sesion/totp', { desafio, codigo: totp });
    if (r.ok) return destino(r.body.siguiente);
    setError(r.body?.mensaje);
    if (r.body?.codigo === 'DESAFIO_VENCIDO') setDesafio(null);
  };

  const reenviarEnlace = async () => {
    await api.post('/verificar-correo/reenviar', { correo });
    setInfo(T.revisaCorreo);
  };

  if (desafio)
    return (
      <>
        <h1>Verificación en dos pasos</h1>
        <Aviso>{error}</Aviso>
        <form onSubmit={verificarTotp}>
        <fieldset className="sin-borde" disabled={!hidratado}>
          <Campo id="totp" etiqueta="Código de tu aplicación de autenticación" valor={totp} onCambio={setTotp} inputMode="numeric" autoComplete="one-time-code" />
          <button type="submit">Verificar código</button>
          </fieldset>
        </form>
      </>
    );

  return (
    <>
      <h1>Iniciar sesión</h1>
      <Aviso>{error}</Aviso>
      <Aviso tipo="ok">{info}</Aviso>
      {reenviar && (
        <p>
          <button type="button" className="secundario" onClick={reenviarEnlace}>
            {msg('MSG-04')}
          </button>
        </p>
      )}
      <form onSubmit={ingresar}>
        <fieldset className="sin-borde" disabled={!hidratado}>
        <Campo id="correo" etiqueta="Correo electrónico" tipo="email" valor={correo} onCambio={setCorreo} autoComplete="username" inputMode="email" />
        <Campo id="clave" etiqueta="Contraseña" tipo="password" valor={clave} onCambio={setClave} autoComplete="current-password" />
        {pedirCaptcha && <Captcha resuelto={!!captcha} onResolver={setCaptcha} />}
        <div className="acciones">
          <button type="submit">Ingresar</button>
        </div>
        </fieldset>
      </form>
      <p>
        <a href="/recuperar">¿Olvidaste tu contraseña?</a> · <a href="/registro">Crear cuenta</a>
      </p>
    </>
  );
}
