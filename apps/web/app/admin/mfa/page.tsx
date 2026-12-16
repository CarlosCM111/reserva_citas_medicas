'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useSesion } from '@/lib/sesion';
import { Aviso, Campo } from '@/componentes/ui';

interface Solicitud {
  id: string;
  objetivo: string;
  solicitante: string;
  motivo: string;
  documento: string;
}

export default function ReinicioMfa() {
  const { yo, denegado } = useSesion(['admin_general']);
  const [usuarios, setUsuarios] = useState<{ id: string; correo: string; rol: string }[]>([]);
  const [usuarioId, setUsuarioId] = useState('');
  const [documento, setDocumento] = useState('');
  const [verificado, setVerificado] = useState(false);
  const [motivo, setMotivo] = useState('');
  const [pendientes, setPendientes] = useState<Solicitud[]>([]);
  const [aviso, setAviso] = useState<{ t: 'ok' | 'error'; m: string } | null>(null);
  const cargar = () => api.get<Solicitud[]>('/admin/mfa-reinicios').then((r) => r.ok && setPendientes(r.body));
  useEffect(() => {
    if (!yo) return;
    api.get('/admin/usuarios').then((r) => r.ok && setUsuarios(r.body));
    cargar();
  }, [yo]);
  const solicitar = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await api.post('/admin/mfa-reinicios', { usuarioId, documento: verificado ? documento : '', verificadoPor: verificado ? 'videollamada' : '', motivo });
    setAviso(r.ok ? { t: 'ok', m: 'Solicitud registrada. Debe aprobarla otro Administrador general' } : { t: 'error', m: r.body?.mensaje });
    cargar();
  };
  const aprobar = async (id: string) => {
    const r = await api.post(`/admin/mfa-reinicios/${id}/aprobar`);
    setAviso(r.ok ? { t: 'ok', m: r.body.mensaje } : { t: 'error', m: r.body?.mensaje });
    cargar();
  };
  if (denegado) return <Aviso>No tienes permisos para ver esta página</Aviso>;
  return (
    <>
      <h1>Reinicio de verificación en dos pasos</h1>
      {aviso && <Aviso tipo={aviso.t}>{aviso.m}</Aviso>}
      <form onSubmit={solicitar}>
        <div className="campo">
          <label htmlFor="usuario">Usuario</label>
          <select id="usuario" value={usuarioId} onChange={(e) => setUsuarioId(e.target.value)}>
            <option value="">Selecciona un usuario</option>
            {usuarios.map((u) => (
              <option key={u.id} value={u.id}>
                {u.correo}
              </option>
            ))}
          </select>
        </div>
        <fieldset>
          <legend>Verificación de identidad</legend>
          <label className="politica">
            <input type="checkbox" checked={verificado} onChange={(e) => setVerificado(e.target.checked)} /> Verifiqué la identidad por videollamada
          </label>
          <Campo id="documento" etiqueta="Documento verificado" valor={documento} onCambio={setDocumento} />
        </fieldset>
        <Campo id="motivo" etiqueta="Motivo" valor={motivo} onCambio={setMotivo} />
        <button type="submit">Solicitar reinicio</button>
      </form>
      <h2>Solicitudes pendientes</h2>
      {pendientes.length === 0 ? (
        <p>No hay solicitudes pendientes.</p>
      ) : (
        <ul>
          {pendientes.map((p) => (
            <li key={p.id}>
              {p.objetivo} · {p.motivo} · solicitó {p.solicitante}{' '}
              <button type="button" onClick={() => aprobar(p.id)} aria-label={`Aprobar reinicio de ${p.objetivo}`}>
                Aprobar
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
