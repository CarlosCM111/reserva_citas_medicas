'use client';
import { useEffect, useState } from 'react';
import { api, irALogin } from '@/lib/api';
import { useSesion } from '@/lib/sesion';
import { Aviso } from '@/componentes/ui';

interface Dia {
  fecha: string;
  turnos: { id: string; hora: string; estado: string; medico: string; sede: string }[];
}

export default function AgendaDia() {
  const { yo, denegado } = useSesion(['medico', 'recepcionista', 'admin_sede', 'admin_general']);
  const [dia, setDia] = useState<Dia | null>(null);
  useEffect(() => {
    if (!yo) return;
    api.get<Dia>('/agenda/dia').then((r) => {
      if (r.status === 401) return irALogin();
      if (r.ok) setDia(r.body);
    });
  }, [yo]);
  if (denegado) return <Aviso>No tienes permisos para ver esta página</Aviso>;
  return (
    <>
      <h1>Agenda del día</h1>
      {dia && (
        <>
          <p>{dia.fecha}</p>
          {dia.turnos.length === 0 ? (
            <p>No hay turnos para hoy.</p>
          ) : (
            <table>
              <caption className="ayuda">Turnos del día</caption>
              <thead>
                <tr>
                  <th scope="col">Hora</th>
                  <th scope="col">Médico</th>
                  <th scope="col">Sede</th>
                  <th scope="col">Estado</th>
                </tr>
              </thead>
              <tbody>
                {dia.turnos.map((t) => (
                  <tr key={t.id}>
                    <td>{t.hora}</td>
                    <td>{t.medico}</td>
                    <td>{t.sede}</td>
                    <td>{t.estado}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </>
  );
}
