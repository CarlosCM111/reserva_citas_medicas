'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useSesion } from '@/lib/sesion';
import { Aviso } from '@/componentes/ui';

interface Def {
  clave: string;
  nombre: string;
  unidad: string;
  editable: boolean;
  admitidos?: number[];
}

export default function Parametros() {
  const { yo, denegado } = useSesion(['admin_general']);
  const [version, setVersion] = useState(0);
  const [defs, setDefs] = useState<Def[]>([]);
  const [valores, setValores] = useState<Record<string, unknown>>({});
  const [editados, setEditados] = useState<Record<string, string>>({});
  const [aviso, setAviso] = useState<{ t: 'ok' | 'error'; m: string } | null>(null);
  useEffect(() => {
    if (!yo) return;
    api.get('/parametros').then((r) => {
      setVersion(r.body.version);
      setDefs(r.body.definiciones);
      setValores(r.body.valores);
    });
  }, [yo]);
  const guardar = async (e: React.FormEvent) => {
    e.preventDefault();
    const cambios = Object.fromEntries(Object.entries(editados).map(([k, v]) => [k, Number(v)]));
    const r = await api.put('/parametros', { version, cambios });
    if (r.ok) {
      setVersion(r.body.version);
      setValores({ ...valores, ...cambios });
      setEditados({});
      setAviso({ t: 'ok', m: r.body.mensaje });
    } else setAviso({ t: 'error', m: r.body?.mensaje });
  };
  if (denegado) return <Aviso>No tienes permisos para ver esta página</Aviso>;
  return (
    <>
      <h1>Parámetros del sistema</h1>
      <p>
        Versión vigente: <strong data-testid="version-parametros">{version}</strong>
      </p>
      {aviso && <Aviso tipo={aviso.t}>{aviso.m}</Aviso>}
      <form onSubmit={guardar}>
        {defs
          .filter((d) => d.editable && d.unidad !== 'lista')
          .map((d) => (
            <div className="campo" key={d.clave}>
              <label htmlFor={d.clave}>
                {d.clave} · {d.nombre} ({d.unidad})
              </label>
              <input id={d.clave} type="number" value={editados[d.clave] ?? String(valores[d.clave] ?? '')} onChange={(e) => setEditados({ ...editados, [d.clave]: e.target.value })} />
            </div>
          ))}
        <button type="submit">Guardar parámetros</button>
      </form>
    </>
  );
}
