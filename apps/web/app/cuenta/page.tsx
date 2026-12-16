'use client';
/** Mi cuenta: preferencias (HU-1.4) y derechos del titular (HU-1.6): celular, copia de datos y eliminación. */
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useSesion } from '@/lib/sesion';
import { Aviso, Campo } from '@/componentes/ui';

export default function Cuenta() {
  const { yo } = useSesion(['paciente']);
  const [p, setP] = useState<{ correo: boolean; correoNota: string; whatsapp: boolean; celular: string | null; celularVerificado: boolean } | null>(null);
  const [aviso, setAviso] = useState<{ t: 'ok' | 'error'; m: string } | null>(null);
  const [nuevoCel, setNuevoCel] = useState('');
  const [codigoEnviado, setCodigoEnviado] = useState(false);
  const [codigo, setCodigo] = useState('');
  const [celular, setCelular] = useState<string | null>(null);
  const [copia, setCopia] = useState<{ id: string; mensaje: string } | null>(null);
  const [confirmarBaja, setConfirmarBaja] = useState(false);
  const [eliminada, setEliminada] = useState('');

  useEffect(() => {
    if (yo) api.get('/preferencias').then((r) => setP(r.body));
    if (yo) setCelular(yo.celular);
    const id = new URLSearchParams(window.location.search).get('copia');
    if (id) setCopia({ id, mensaje: 'Tus datos están listos' });
  }, [yo]);

  const cambiarWhatsapp = async (v: boolean) => {
    const r = await api.put('/preferencias', { whatsapp: v });
    if (r.ok) {
      setP(r.body);
      setAviso({ t: 'ok', m: 'Preferencias guardadas' });
    } else setAviso({ t: 'error', m: r.body?.mensaje });
  };

  async function pedirCodigo(e: React.FormEvent) {
    e.preventDefault();
    const r = await api.post('/celular/codigo', { canal: 'sms', celular: nuevoCel });
    if (r.ok && r.body?.enviado) {
      setCodigoEnviado(true);
      setAviso({ t: 'ok', m: `Enviamos un código al ${r.body.celular}` });
    } else setAviso({ t: 'error', m: r.body?.mensaje ?? 'No pudimos enviar el código' });
  }

  async function confirmarCodigo(e: React.FormEvent) {
    e.preventDefault();
    const r = await api.post('/celular/verificar', { codigo });
    if (r.ok) {
      setCelular(r.body.celular);
      setCodigoEnviado(false);
      setCodigo('');
      setNuevoCel('');
      setAviso({ t: 'ok', m: `Celular actualizado: ${r.body.celular}` });
    } else setAviso({ t: 'error', m: r.body?.mensaje ?? 'Código incorrecto' });
  }

  async function descargar() {
    const r = await api.post<{ id: string; mensaje: string }>('/mis-datos/copia');
    if (r.ok) setCopia(r.body);
    else setAviso({ t: 'error', m: r.body?.mensaje });
  }

  async function eliminar() {
    const r = await api.post<{ mensaje: string }>('/mis-datos/supresion', { confirmar: true });
    setConfirmarBaja(false);
    if (r.ok) setEliminada(r.body.mensaje);
    else setAviso({ t: 'error', m: r.body?.mensaje });
  }

  if (eliminada)
    return (
      <>
        <h1>Cuenta eliminada</h1>
        <Aviso tipo="ok">{eliminada}</Aviso>
        <a href="/">Ir al inicio</a>
      </>
    );

  return (
    <>
      <h1>Mi cuenta</h1>
      {yo && (
        <div className="tarjeta">
          <p>
            {yo.nombres} {yo.apellidos} · {yo.correo}
          </p>
          <p>
            Celular: <span data-testid="celular">{celular ?? yo.celular}</span> ({yo.estadoCelular === 'verificado' ? 'verificado' : 'sin verificar'}) · Estado de la cuenta:{' '}
            <span data-testid="estado-cuenta">{yo.estadoCuenta}</span>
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
      {yo && (
        <>
          <h2>Actualizar datos</h2>
          {!codigoEnviado ? (
            <form aria-label="Cambiar celular" onSubmit={pedirCodigo}>
              <Campo id="nuevo-celular" etiqueta="Nuevo celular" valor={nuevoCel} onCambio={setNuevoCel} inputMode="tel" />
              <button type="submit">Enviar código</button>
            </form>
          ) : (
            <form aria-label="Confirmar celular" onSubmit={confirmarCodigo}>
              <Campo id="codigo-celular" etiqueta="Código recibido" valor={codigo} onCambio={setCodigo} inputMode="numeric" />
              <button type="submit">Confirmar celular</button>
            </form>
          )}
          <h2>Mis datos personales</h2>
          <p className="ayuda">Puedes pedir una copia de tus datos o eliminar tu cuenta (Ley 1581 de 2012).</p>
          <div className="acciones">
            <button type="button" className="secundario" onClick={descargar}>
              Descargar mis datos
            </button>
            <button type="button" className="secundario" onClick={() => setConfirmarBaja(true)}>
              Eliminar mi cuenta
            </button>
          </div>
          {copia && (
            <div className="aviso aviso-ok" role="status">
              <p>{copia.mensaje}</p>
              <p>
                <a href={`/api/mis-datos/copia/${copia.id}/pdf`}>Descargar PDF</a> · <a href={`/api/mis-datos/copia/${copia.id}/json`}>Descargar JSON</a>
              </p>
            </div>
          )}
          {confirmarBaja && (
            <div role="dialog" aria-modal="true" aria-label="Eliminar mi cuenta" className="tarjeta">
              <p>Tu cuenta se desactivará y tus datos personales se anonimizarán. Los pagos y la auditoría se conservan bloqueados por obligación legal. Esta acción no se puede deshacer.</p>
              <div className="acciones">
                <button type="button" onClick={eliminar}>
                  Confirmar eliminación
                </button>
                <button type="button" className="secundario" onClick={() => setConfirmarBaja(false)}>
                  No eliminar
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </>
  );
}
