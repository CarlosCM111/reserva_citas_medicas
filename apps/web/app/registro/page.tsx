'use client';
import { useState } from 'react';
import { T } from '@medireserva/mensajes';
import { api, useHidratado } from '@/lib/api';
import { Aviso, Campo } from '@/componentes/ui';

const VACIO = { tipoDocumento: 'CC', documento: '', nombres: '', apellidos: '', nacimiento: '', correo: '', celular: '', clave: '' };

export default function Registro() {
  const hidratado = useHidratado();
  const [d, setD] = useState(VACIO);
  const [acepta, setAcepta] = useState(false);
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [mensaje, setMensaje] = useState('');
  const [listo, setListo] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const cambiar = (k: keyof typeof VACIO) => (v: string) => setD({ ...d, [k]: v });

  const enviar = async (e: React.FormEvent) => {
    e.preventDefault();
    setEnviando(true);
    const r = await api.post('/registro', { ...d, aceptaPolitica: acepta, versionPolitica: '2026-12' });
    setEnviando(false);
    if (r.ok) {
      setListo(true);
      return;
    }
    setErrores(r.body?.errores ?? {});
    setMensaje(r.body?.mensaje ?? 'No pudimos crear la cuenta');
  };

  if (listo)
    return (
      <>
        <h1>Crear cuenta</h1>
        <Aviso tipo="ok">{T.revisaCorreo}</Aviso>
      </>
    );

  return (
    <>
      <h1>Crear cuenta</h1>
      <Aviso>{mensaje && !Object.keys(errores).length ? mensaje : ''}</Aviso>
      <form onSubmit={enviar} noValidate>
        <fieldset className="sin-borde" disabled={!hidratado}>
        <div className="campo">
          <label htmlFor="tipoDocumento">Tipo de documento</label>
          <select id="tipoDocumento" value={d.tipoDocumento} onChange={(e) => cambiar('tipoDocumento')(e.target.value)} aria-describedby={errores.tipoDocumento ? 'tipoDocumento-error' : undefined}>
            <option value="CC">Cédula de ciudadanía (CC)</option>
            <option value="CE">Cédula de extranjería (CE)</option>
            <option value="PA">Pasaporte (PA)</option>
          </select>
          {errores.tipoDocumento && <p id="tipoDocumento-error" className="error-campo">{errores.tipoDocumento}</p>}
        </div>
        <Campo id="documento" etiqueta="Número de documento" valor={d.documento} onCambio={cambiar('documento')} error={errores.documento} />
        <Campo id="nombres" etiqueta="Nombres" valor={d.nombres} onCambio={cambiar('nombres')} error={errores.nombres} autoComplete="given-name" />
        <Campo id="apellidos" etiqueta="Apellidos" valor={d.apellidos} onCambio={cambiar('apellidos')} error={errores.apellidos} autoComplete="family-name" />
        <Campo id="nacimiento" etiqueta="Fecha de nacimiento" tipo="date" valor={d.nacimiento} onCambio={cambiar('nacimiento')} error={errores.nacimiento} autoComplete="bday" />
        <Campo id="correo" etiqueta="Correo electrónico" tipo="email" valor={d.correo} onCambio={cambiar('correo')} error={errores.correo} autoComplete="email" inputMode="email" />
        <Campo id="celular" etiqueta="Celular" tipo="tel" valor={d.celular} onCambio={cambiar('celular')} error={errores.celular} autoComplete="tel" ayuda="Celular colombiano, por ejemplo +57 300 123 4567" />
        <Campo id="clave" etiqueta="Contraseña" tipo="password" valor={d.clave} onCambio={cambiar('clave')} error={errores.clave} autoComplete="new-password" ayuda="Mínimo 10 caracteres, con al menos una letra y un número" />
        <label className="politica">
          <input type="checkbox" checked={acepta} onChange={(e) => setAcepta(e.target.checked)} />
          <span>
            Acepto la <a href="/politica-datos">política de tratamiento de datos</a> (versión 2026-12)
          </span>
        </label>
        {!acepta && (
          <p id="politica-ayuda" className="ayuda">
            {T.politicaObligatoria}
          </p>
        )}
        {errores.aceptaPolitica && <p className="error-campo">{errores.aceptaPolitica}</p>}
        <div className="acciones">
          <button type="submit" disabled={!acepta || enviando} aria-describedby={!acepta ? 'politica-ayuda' : undefined}>
            Crear cuenta
          </button>
        </div>
        </fieldset>
      </form>
    </>
  );
}
