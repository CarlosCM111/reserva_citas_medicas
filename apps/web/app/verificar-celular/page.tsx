'use client';
import { useEffect, useState } from 'react';
import { T } from '@medireserva/mensajes';
import { api, irALogin } from '@/lib/api';
import { Aviso, Campo } from '@/componentes/ui';

interface Estado {
  celular: string;
  estado: string;
  ofrecerLlamada: boolean;
  proveedorDisponible: boolean;
  mensaje: string | null;
}

export default function VerificarCelular() {
  const [e, setE] = useState<Estado | null>(null);
  const [numero, setNumero] = useState('');
  const [codigo, setCodigo] = useState('');
  const [aviso, setAviso] = useState<{ t: 'error' | 'ok' | 'info'; m: string } | null>(null);
  const [vencido, setVencido] = useState(false);
  const [llamada, setLlamada] = useState(false);

  const cargar = async () => {
    const r = await api.get<Estado>('/celular');
    if (r.status === 401) return irALogin();
    setE(r.body);
    setNumero(r.body.celular);
    setLlamada(r.body.ofrecerLlamada);
    if (r.body.mensaje) setAviso({ t: 'info', m: r.body.mensaje });
  };
  useEffect(() => {
    cargar();
  }, []);

  const pedir = async (canal: 'sms' | 'voz') => {
    setVencido(false);
    const r = await api.post('/celular/codigo', { canal, celular: numero });
    if (!r.ok) return setAviso({ t: 'error', m: r.body?.mensaje });
    if (r.body.enviado) {
      setAviso({ t: 'ok', m: `Te ${canal === 'voz' ? 'llamaremos con' : 'enviamos'} un código al ${r.body.celular}` });
      setNumero(r.body.celular);
      if (r.body.ofrecerLlamada) setLlamada(true);
    } else {
      setAviso({ t: 'info', m: r.body.mensaje });
      if (r.body.ofrecerLlamada) setLlamada(true);
      if (r.body.estado === 'sin_verificar') setE((x) => (x ? { ...x, estado: 'sin_verificar', proveedorDisponible: false } : x));
    }
  };

  const verificar = async (ev: React.FormEvent) => {
    ev.preventDefault();
    const r = await api.post('/celular/verificar', { codigo });
    if (r.ok) return window.location.assign(r.body.siguiente ?? '/mis-citas');
    setVencido(r.body?.codigo === 'CODIGO_VENCIDO' || r.body?.codigo === 'CODIGO_INVALIDADO');
    setAviso({ t: 'error', m: r.body?.mensaje });
  };

  if (!e) return <h1>Verifica tu celular</h1>;
  const caido = !e.proveedorDisponible || e.estado === 'sin_verificar';
  return (
    <>
      <h1>Verifica tu celular</h1>
      {aviso && <Aviso tipo={aviso.t}>{aviso.m}</Aviso>}
      {caido ? (
        <div className="tarjeta">
          <p>
            Estado del celular: <strong>{T.sinVerificar}</strong>
          </p>
          <a href="/mis-citas">Continuar a Mis citas</a>
        </div>
      ) : (
        <>
          <div className="tarjeta">
            <p>
              Número actual: <strong data-testid="celular-actual">{e.celular}</strong>
            </p>
            <Campo id="numero" etiqueta="Celular" tipo="tel" valor={numero} onCambio={setNumero} inputMode="tel" ayuda="Puedes corregirlo antes de pedir el código" />
            <div className="acciones">
              <button type="button" onClick={() => pedir('sms')}>
                {vencido ? 'Pedir otro código' : 'Enviar código por SMS'}
              </button>
              {llamada && (
                <button type="button" className="secundario" onClick={() => pedir('voz')}>
                  Recibir el código por llamada
                </button>
              )}
            </div>
          </div>
          <form onSubmit={verificar}>
            <Campo id="codigo" etiqueta="Código de 6 dígitos" valor={codigo} onCambio={setCodigo} inputMode="numeric" autoComplete="one-time-code" />
            <button type="submit">Verificar</button>
          </form>
        </>
      )}
    </>
  );
}
