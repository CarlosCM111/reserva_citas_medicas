'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useSesion } from '@/lib/sesion';
import { Aviso } from '@/componentes/ui';

export default function Cuenta() {
  const { yo } = useSesion(['paciente']);
  const [p, setP] = useState<{ correo: boolean; correoNota: string; whatsapp: boolean; celular: string | null; celularVerificado: boolean } | null>(null);
  const [aviso, setAviso] = useState<{ t: 'ok' | 'error'; m: string } | null>(null);
  useEffect(() => {
    if (yo) api.get('/preferencias').then((r) => setP(r.body));
  }, [yo]);
  const cambiarWhatsapp = async (v: boolean) => {
    const r = await api.put('/preferencias', { whatsapp: v });
    if (r.ok) {
      setP(r.body);
      setAviso({ t: 'ok', m: 'Preferencias guardadas' });
    } else setAviso({ t: 'error', m: r.body?.mensaje });
  };
  return (
    <>
      <h1>Mi cuenta</h1>
      {yo && (
        <div className="tarjeta">
          <p>
            {yo.nombres} {yo.apellidos} · {yo.correo}
          </p>
          <p>
            Celular: {yo.celular} ({yo.estadoCelular === 'verificado' ? 'verificado' : 'sin verificar'}) · Estado de la cuenta: {yo.estadoCuenta}
          </p>
        </div>
      )}
      {aviso && <Aviso tipo={aviso.t}>{aviso.m}</Aviso>}
      {p && (
        <fieldset>
          <legend>Preferencias de notificación</legend>
          <label className="politica">
            <input type="checkbox" checked disabled aria-describedby="nota-correo" /> Correo electrónico
          </label>
          <p id="nota-correo" className="ayuda">
            {p.correoNota}
          </p>
          <label className="politica">
            <input type="checkbox" checked={p.whatsapp} onChange={(e) => cambiarWhatsapp(e.target.checked)} /> WhatsApp
          </label>
        </fieldset>
      )}
    </>
  );
}
