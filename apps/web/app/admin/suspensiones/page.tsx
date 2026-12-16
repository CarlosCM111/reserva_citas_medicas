'use client';
/** HU-7.2 Suspensiones por inasistencias: solo el Administrador general las levanta, con motivo. */
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useSesion } from '@/lib/sesion';
import { Aviso } from '@/componentes/ui';

interface Suspension {
  usuarioId: string;
  nombre: string;
  correo: string;
  hasta: string;
}

export default function Suspensiones() {
  const { yo, denegado } = useSesion(['admin_sede', 'admin_general']);
  const [lista, setLista] = useState<Suspension[]>([]);
  const [motivos, setMotivos] = useState<Record<string, string>>({});
  const [aviso, setAviso] = useState<{ t: 'ok' | 'error'; m: string } | null>(null);
  const cargar = () => api.get<{ suspensiones: Suspension[] }>('/admin/suspensiones').then((r) => r.ok && setLista(r.body.suspensiones));
  useEffect(() => {
    if (yo) cargar();
  }, [yo]);

  async function levantar(id: string) {
    const r = await api.post<{ mensaje: string }>(`/admin/suspensiones/${id}/levantar`, { motivo: motivos[id] ?? '' });
    setAviso({ t: r.ok ? 'ok' : 'error', m: r.body?.mensaje ?? '' });
    if (r.ok) cargar();
  }

  if (denegado) return <Aviso>No tienes permisos para ver esta página</Aviso>;
  return (
    <>
      <h1>Suspensiones por inasistencias</h1>
      {aviso && <Aviso tipo={aviso.t}>{aviso.m}</Aviso>}
      {lista.length === 0 ? (
        <p>No hay pacientes suspendidos.</p>
      ) : (
        <div className="tabla-desplazable">
        <table>
          <caption className="ayuda">Pacientes con la reserva en línea suspendida</caption>
          <thead>
            <tr>
              <th scope="col">Paciente</th>
              <th scope="col">Suspendida hasta</th>
              {yo?.rol === 'admin_general' && <th scope="col">Levantar</th>}
            </tr>
          </thead>
          <tbody>
            {lista.map((s) => (
              <tr key={s.usuarioId}>
                <td>
                  {s.nombre} <span className="ayuda">· {s.correo}</span>
                </td>
                <td>{s.hasta}</td>
                {yo?.rol === 'admin_general' && (
                  <td>
                    <label htmlFor={`m-${s.usuarioId}`}>Motivo</label>
                    <input id={`m-${s.usuarioId}`} value={motivos[s.usuarioId] ?? ''} onChange={(e) => setMotivos({ ...motivos, [s.usuarioId]: e.target.value })} />
                    <button type="button" className="secundario" onClick={() => levantar(s.usuarioId)}>
                      Levantar suspensión
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      )}
    </>
  );
}
