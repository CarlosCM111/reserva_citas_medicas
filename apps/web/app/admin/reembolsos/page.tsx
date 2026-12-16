'use client';
/** HU-6.4 Bandeja "Reembolsos pendientes de gestión manual" (solo Administrador general). */
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useSesion } from '@/lib/sesion';
import { Aviso } from '@/componentes/ui';

interface Caso {
  id: string;
  codigo: string | null;
  paciente: string;
  montoTexto: string;
  ultimos4: string | null;
  fechaMaxima: string;
}

export default function Reembolsos() {
  const { yo, denegado } = useSesion(['admin_general']);
  const [casos, setCasos] = useState<Caso[]>([]);
  const [soporte, setSoporte] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState('');
  const cargar = () => api.get<{ casos: Caso[] }>('/admin/reembolsos').then((r) => r.ok && setCasos(r.body.casos));
  useEffect(() => {
    if (yo) cargar();
  }, [yo]);
  if (denegado) return <Aviso>No tienes permisos para ver esta página</Aviso>;
  return (
    <>
      <h1>Reembolsos pendientes de gestión manual</h1>
      <Aviso tipo="ok">{msg}</Aviso>
      {casos.length === 0 ? (
        <p>No hay reembolsos pendientes.</p>
      ) : (
        <ul>
          {casos.map((c) => (
            <li key={c.id} className="tarjeta">
              <p>
                {c.codigo ?? 'Sin código'} · {c.paciente} · {c.montoTexto} · tarjeta terminada en {c.ultimos4} · fecha máxima {c.fechaMaxima}
              </p>
              <label htmlFor={`s-${c.id}`}>Soporte de la transferencia</label>
              <input id={`s-${c.id}`} value={soporte[c.id] ?? ''} onChange={(e) => setSoporte({ ...soporte, [c.id]: e.target.value })} />
              <button
                type="button"
                onClick={async () => {
                  const r = await api.post<{ estado: string; anotacion: string; mensaje?: string }>(`/admin/reembolsos/${c.id}/manual`, { soporte: soporte[c.id] });
                  setMsg(r.ok ? `${r.body.estado} · ${r.body.anotacion}` : (r.body?.mensaje ?? 'No se pudo registrar'));
                  cargar();
                }}
              >
                Registrar reembolso manual
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
