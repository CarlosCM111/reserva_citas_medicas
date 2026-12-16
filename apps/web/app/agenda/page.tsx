'use client';
/** HU-3.5 Agenda del día: el médico ve la suya; recepción, la de su sede, con filtro por médico. Sin datos de tarjeta. */
import { useEffect, useState } from 'react';
import { api, irALogin } from '@/lib/api';
import { useSesion } from '@/lib/sesion';
import { Aviso } from '@/componentes/ui';

interface Agenda {
  titulo: string;
  fecha: string;
  medicos: { id: string; nombre: string }[];
  citas: { id: string; hora: string; paciente: string; documento: string | null; especialidad: string; medico: string; sede: string; estado: string; estadoPago: string; cobertura: string }[];
}

export default function AgendaDia() {
  const { yo, denegado } = useSesion(['medico', 'recepcionista', 'admin_sede', 'admin_general']);
  const [medico, setMedico] = useState('');
  const [agenda, setAgenda] = useState<Agenda | null>(null);
  const [version, setVersion] = useState(0);
  const [aviso, setAviso] = useState<{ tipo: 'ok' | 'error'; texto: string } | null>(null);
  /** HU-7.1: registrar asistencia o corregirla (la corrección pide motivo). */
  async function marcar(id: string, resultado: string, actual: string) {
    const correccion = actual === 'Atendida' || actual === 'No asistió';
    const motivo = correccion ? window.prompt('Motivo de la corrección') ?? '' : undefined;
    const r = await api.post<{ mensaje: string }>(`/citas/${id}/asistencia`, { resultado, motivo });
    setAviso({ tipo: r.ok ? 'ok' : 'error', texto: r.body?.mensaje ?? '' });
    if (r.ok) setVersion((v) => v + 1);
  }
  useEffect(() => {
    if (!yo) return;
    api.get<Agenda>(`/agenda-dia${medico ? `?medicoId=${medico}` : ''}`).then((r) => {
      if (r.status === 401) return irALogin();
      if (r.ok) setAgenda(r.body);
    });
  }, [yo, medico, version]);
  if (denegado) return <Aviso>No tienes permisos para ver esta página</Aviso>;
  return (
    <>
      <h1>Agenda del día</h1>
      {yo?.rol === 'medico' && (
        <p>
          <a href="/agenda/bloqueos">Bloquear horarios</a>
        </p>
      )}
      {yo && yo.rol !== 'medico' && (
        <p>
          <a href="/agenda/bloqueos">Bloqueos de agenda</a>
        </p>
      )}
      {aviso && (
        <div className={`aviso ${aviso.tipo === 'ok' ? 'aviso-ok' : ''}`} role={aviso.tipo === 'ok' ? 'status' : 'alert'}>
          {aviso.texto}
        </div>
      )}
      {agenda && (
        <>
          <p>{agenda.fecha}</p>
          {yo?.rol !== 'medico' && agenda.medicos.length > 0 && (
            <div className="campo">
              <label htmlFor="filtro-medico">Médico</label>
              <select id="filtro-medico" value={medico} onChange={(e) => setMedico(e.target.value)}>
                <option value="">Todos</option>
                {agenda.medicos.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.nombre}
                  </option>
                ))}
              </select>
            </div>
          )}
          {agenda.citas.length === 0 ? (
            <p>No hay citas para hoy.</p>
          ) : (
            <div className="tabla-desplazable">
            <table>
              <caption className="ayuda">Citas del día</caption>
              <thead>
                <tr>
                  <th scope="col">Hora</th>
                  <th scope="col">Paciente</th>
                  <th scope="col">Especialidad</th>
                  <th scope="col">Médico</th>
                  <th scope="col">Estado</th>
                  <th scope="col">Pago</th>
                  <th scope="col">Cobertura</th>
                  <th scope="col">Asistencia</th>
                </tr>
              </thead>
              <tbody>
                {agenda.citas.map((c) => (
                  <tr key={c.id}>
                    <td>{c.hora}</td>
                    <td>
                      {c.paciente}
                      {c.documento && <span className="ayuda"> · {c.documento}</span>}
                    </td>
                    <td>{c.especialidad}</td>
                    <td>{c.medico}</td>
                    <td>{c.estado}</td>
                    <td>{c.estadoPago}</td>
                    <td>{c.cobertura}</td>
                    <td>
                      {['Confirmada', 'Atendida', 'No asistió'].includes(c.estado) && (
                        <div className="acciones" aria-label={`Asistencia de las ${c.hora}`}>
                          {['Atendida', 'No asistió'].filter((x) => x !== c.estado).map((x) => (
                            <button key={x} type="button" className="secundario" onClick={() => marcar(c.id, x, c.estado)}>
                              {x}
                            </button>
                          ))}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          )}
        </>
      )}
    </>
  );
}
