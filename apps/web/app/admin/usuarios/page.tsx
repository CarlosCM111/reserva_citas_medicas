'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useSesion } from '@/lib/sesion';
import { Aviso, Campo } from '@/componentes/ui';

interface Usuario {
  id: string;
  correo: string;
  nombres: string;
  apellidos: string;
  rol: string;
  activo: boolean;
}
const ROLES: Record<string, string> = { medico: 'Médico', recepcionista: 'Recepcionista', admin_sede: 'Administrador de sede', admin_general: 'Administrador general' };

export default function Usuarios() {
  const { yo, denegado } = useSesion(['admin_sede', 'admin_general']);
  const [lista, setLista] = useState<Usuario[]>([]);
  const [cat, setCat] = useState<{ sedes: { id: string; nombre: string }[]; especialidades: { id: string; nombre: string }[] } | null>(null);
  const [n, setN] = useState({ correo: '', nombres: '', apellidos: '', rol: 'medico' });
  const [sedes, setSedes] = useState<string[]>([]);
  const [esps, setEsps] = useState<string[]>([]);
  const [aviso, setAviso] = useState<{ t: 'ok' | 'error'; m: string } | null>(null);

  const cargar = () => api.get<Usuario[]>('/admin/usuarios').then((r) => r.ok && setLista(r.body));
  useEffect(() => {
    if (!yo) return;
    cargar();
    api.get('/catalogo').then((r) => setCat(r.body));
  }, [yo]);

  const crear = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await api.post('/admin/usuarios', { ...n, sedes, especialidades: esps });
    setAviso(r.ok ? { t: 'ok', m: r.body.mensaje } : { t: 'error', m: r.body?.mensaje });
    if (r.ok) cargar();
  };
  const activar = async (u: Usuario, activo: boolean) => {
    const r = await api.put(`/admin/usuarios/${u.id}`, { activo });
    setAviso(r.ok ? { t: 'ok', m: r.body.mensaje } : { t: 'error', m: r.body?.mensaje });
    cargar();
  };
  const alternar = (lista: string[], set: (v: string[]) => void, id: string) => set(lista.includes(id) ? lista.filter((x) => x !== id) : [...lista, id]);

  if (denegado) return <Aviso>No tienes permisos para ver esta página</Aviso>;
  return (
    <>
      <h1>Usuarios internos</h1>
      {aviso && <Aviso tipo={aviso.t}>{aviso.m}</Aviso>}
      <form onSubmit={crear} aria-labelledby="titulo-nuevo">
        <h2 id="titulo-nuevo">Nuevo usuario</h2>
        <Campo id="correo" etiqueta="Correo" tipo="email" valor={n.correo} onCambio={(v) => setN({ ...n, correo: v })} />
        <Campo id="nombres" etiqueta="Nombres" valor={n.nombres} onCambio={(v) => setN({ ...n, nombres: v })} />
        <Campo id="apellidos" etiqueta="Apellidos" valor={n.apellidos} onCambio={(v) => setN({ ...n, apellidos: v })} />
        <div className="campo">
          <label htmlFor="rol">Rol</label>
          <select id="rol" value={n.rol} onChange={(e) => setN({ ...n, rol: e.target.value })}>
            {Object.entries(ROLES).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </div>
        <fieldset>
          <legend>Sedes</legend>
          {cat?.sedes.map((s) => (
            <label key={s.id} className="politica">
              <input type="checkbox" checked={sedes.includes(s.id)} onChange={() => alternar(sedes, setSedes, s.id)} /> {s.nombre}
            </label>
          ))}
        </fieldset>
        {n.rol === 'medico' && (
          <fieldset>
            <legend>Especialidades</legend>
            {cat?.especialidades.map((s) => (
              <label key={s.id} className="politica">
                <input type="checkbox" checked={esps.includes(s.id)} onChange={() => alternar(esps, setEsps, s.id)} /> {s.nombre}
              </label>
            ))}
          </fieldset>
        )}
        <button type="submit">Crear usuario</button>
      </form>
      <table>
        <caption className="ayuda">Usuarios</caption>
        <thead>
          <tr>
            <th scope="col">Nombre</th>
            <th scope="col">Correo</th>
            <th scope="col">Rol</th>
            <th scope="col">Estado</th>
            <th scope="col">Acción</th>
          </tr>
        </thead>
        <tbody>
          {lista.map((u) => (
            <tr key={u.id}>
              <td>
                {u.nombres} {u.apellidos}
              </td>
              <td>{u.correo}</td>
              <td>{ROLES[u.rol] ?? u.rol}</td>
              <td>{u.activo ? 'Activo' : 'Inactivo'}</td>
              <td>
                <button type="button" className="secundario" onClick={() => activar(u, !u.activo)} aria-label={`${u.activo ? 'Desactivar' : 'Activar'} a ${u.correo}`}>
                  {u.activo ? 'Desactivar' : 'Activar'}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
