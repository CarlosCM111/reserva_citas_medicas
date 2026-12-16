'use client';
/** HU-9.2 Consultar y exportar la auditoría (el Administrador de sede solo ve su sede). */
import { useState } from 'react';
import { api } from '@/lib/api';
import { useSesion } from '@/lib/sesion';
import { Aviso, Campo } from '@/componentes/ui';

interface Evento {
  id: string;
  hora_sede: string;
  autor: string | null;
  rol: string | null;
  accion: string;
  entidad: string | null;
  sede: string | null;
  resultado: string;
}

export default function Auditoria() {
  const { yo, denegado } = useSesion(['admin_sede', 'admin_general']);
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [cita, setCita] = useState('');
  const [usuario, setUsuario] = useState('');
  const [accion, setAccion] = useState('');
  const [eventos, setEventos] = useState<Evento[] | null>(null);
  const [error, setError] = useState('');

  const filtros = () => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries({ desde, hasta, cita, usuario, accion })) if (v.trim()) qs.set(k, v.trim());
    return qs.toString();
  };

  async function consultar(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    const r = await api.get<Evento[]>(`/auditoria?${filtros()}`);
    if (r.ok) setEventos(r.body);
    else {
      setEventos(null);
      setError((r.body as any)?.mensaje ?? 'No pudimos consultar la auditoría');
    }
  }

  if (denegado) return <Aviso>No tienes permisos para ver esta página</Aviso>;
  return (
    <>
      <h1>Auditoría</h1>
      {yo?.rol === 'admin_sede' && <p className="ayuda">Ves solo los eventos de tu sede.</p>}
      <form aria-label="Filtros de auditoría" onSubmit={consultar}>
        <div className="fila">
          <Campo id="a-desde" etiqueta="Desde" tipo="date" valor={desde} onCambio={setDesde} />
          <Campo id="a-hasta" etiqueta="Hasta" tipo="date" valor={hasta} onCambio={setHasta} />
        </div>
        <div className="fila">
          <Campo id="a-cita" etiqueta="Código de cita" valor={cita} onCambio={setCita} />
          <Campo id="a-usuario" etiqueta="Correo del usuario" valor={usuario} onCambio={setUsuario} />
          <Campo id="a-accion" etiqueta="Acción" valor={accion} onCambio={setAccion} />
        </div>
        <div className="acciones">
          <button type="submit">Consultar</button>
          <a className="boton secundario" href={`/api/auditoria/exportar?${filtros()}`}>
            Exportar CSV
          </a>
        </div>
      </form>
      <Aviso>{error}</Aviso>
      {eventos && (
        <div className="tabla-desplazable">
        <table>
          <caption className="ayuda">{eventos.length} eventos en orden cronológico</caption>
          <thead>
            <tr>
              <th scope="col">Fecha y hora</th>
              <th scope="col">Acción</th>
              <th scope="col">Autor</th>
              <th scope="col">Rol</th>
              <th scope="col">Sede</th>
              <th scope="col">Resultado</th>
            </tr>
          </thead>
          <tbody>
            {eventos.map((e) => (
              <tr key={e.id}>
                <td>{e.hora_sede}</td>
                <td>{e.accion}</td>
                <td>{e.autor ?? 'Sistema'}</td>
                <td>{e.rol ?? '-'}</td>
                <td>{e.sede ?? '-'}</td>
                <td>{e.resultado}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      )}
    </>
  );
}
