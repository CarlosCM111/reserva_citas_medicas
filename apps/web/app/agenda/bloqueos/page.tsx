'use client';
/** HU-3.2 Bloquear horarios sin citas: motivo interno obligatorio de 1 a 200 caracteres. */
import { useEffect, useState } from 'react';
import { api, irALogin, useHidratado } from '@/lib/api';
import { useSesion } from '@/lib/sesion';
import { Aviso, Campo } from '@/componentes/ui';

interface Bloqueo {
  id: string;
  medico: string;
  inicio: string;
  fin: string;
  motivo: string;
}
interface Catalogo {
  sedes: { id: string; nombre: string }[];
  medicos: { id: string; nombre: string; combinaciones: { sedeId: string }[] }[];
}

const local = (iso: string) => new Date(iso).toLocaleString('es-CO', { timeZone: 'America/Bogota', dateStyle: 'short', timeStyle: 'short' });

export default function Bloqueos() {
  const { yo, denegado } = useSesion(['medico', 'recepcionista', 'admin_sede', 'admin_general']);
  const hidratado = useHidratado();
  const [cat, setCat] = useState<Catalogo | null>(null);
  const [lista, setLista] = useState<Bloqueo[]>([]);
  const [medico, setMedico] = useState('');
  const [sede, setSede] = useState('');
  const [inicio, setInicio] = useState('');
  const [fin, setFin] = useState('');
  const [motivo, setMotivo] = useState('');
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const [impacto, setImpacto] = useState<string[] | null>(null);
  const [avisos, setAvisos] = useState<string[]>([]);

  const cargar = () =>
    api.get<Bloqueo[]>('/bloqueos').then((r) => {
      if (r.status === 401) return irALogin();
      if (r.ok) setLista(r.body);
    });
  useEffect(() => {
    if (!yo) return;
    cargar();
    api.get<Catalogo>('/catalogo').then((r) => r.ok && setCat(r.body));
    if (yo.sedes[0]) setSede(yo.sedes[0]);
  }, [yo]);

  async function guardar(ev?: React.FormEvent, confirmar = false) {
    ev?.preventDefault();
    setError('');
    setOk('');
    setAvisos([]);
    const r = await api.post<{ mensaje: string; avisos?: string[]; codigo?: string }>('/bloqueos', {
      medicoId: yo?.rol === 'medico' ? undefined : medico,
      sedeId: yo?.rol === 'medico' ? undefined : sede,
      inicio: inicio.replace('T', 'T'),
      fin,
      motivo,
      confirmar,
    });
    setImpacto(null);
    if (r.ok) {
      setOk(r.body.mensaje);
      setAvisos(r.body.avisos ?? []);
      setMotivo('');
      cargar();
    } else if (r.body?.codigo === 'CONFIRMAR_IMPACTO') setImpacto(r.body.avisos ?? [r.body.mensaje]);
    else setError(r.body?.mensaje ?? 'No pudimos guardar el bloqueo');
  }

  async function eliminar(id: string) {
    const r = await api.del<{ mensaje: string }>(`/bloqueos/${id}`);
    if (r.ok) {
      setOk(r.body.mensaje);
      cargar();
    } else setError(r.body?.mensaje ?? 'No pudimos eliminar el bloqueo');
  }

  if (denegado) return <Aviso>No tienes permisos para ver esta página</Aviso>;
  const medicos = cat?.medicos.filter((m) => !sede || m.combinaciones.some((c) => c.sedeId === sede)) ?? [];
  return (
    <>
      <h1>Bloquear horarios</h1>
      <Aviso tipo="ok">{ok}</Aviso>
      <Aviso>{error}</Aviso>
      {avisos.length > 0 && (
        <ul aria-label="Resultado del bloqueo">
          {avisos.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
      )}
      {impacto && (
        <div role="dialog" aria-modal="true" aria-label="Confirmar bloqueo" className="tarjeta">
          <h2>Confirmar bloqueo</h2>
          <ul>
            {impacto.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
          <div className="acciones">
            <button type="button" onClick={() => guardar(undefined, true)}>
              Confirmar bloqueo
            </button>
            <button type="button" className="secundario" onClick={() => setImpacto(null)}>
              No bloquear
            </button>
          </div>
        </div>
      )}
      <form onSubmit={guardar} aria-label="Nuevo bloqueo">
        <fieldset className="sin-borde" disabled={!hidratado}>
          {yo && yo.rol !== 'medico' && (
            <div className="fila">
              <div className="campo">
                <label htmlFor="sede">Sede</label>
                <select id="sede" value={sede} onChange={(e) => setSede(e.target.value)}>
                  <option value="">Selecciona</option>
                  {cat?.sedes.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.nombre}
                    </option>
                  ))}
                </select>
              </div>
              <div className="campo">
                <label htmlFor="medico">Médico</label>
                <select id="medico" value={medico} onChange={(e) => setMedico(e.target.value)}>
                  <option value="">Selecciona</option>
                  {medicos.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.nombre}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}
          <div className="fila">
            <Campo id="inicio" etiqueta="Desde" tipo="datetime-local" valor={inicio} onCambio={setInicio} />
            <Campo id="fin" etiqueta="Hasta" tipo="datetime-local" valor={fin} onCambio={setFin} />
          </div>
          <Campo id="motivo" etiqueta="Motivo (interno, no lo ven los pacientes)" valor={motivo} onCambio={setMotivo} />
          <button type="submit">Guardar bloqueo</button>
        </fieldset>
      </form>
      <h2>Bloqueos vigentes</h2>
      {lista.length === 0 ? (
        <p>No hay bloqueos.</p>
      ) : (
        <ul>
          {lista.map((b) => (
            <li key={b.id}>
              {b.medico}: {local(b.inicio)} a {local(b.fin)} · {b.motivo}{' '}
              <button type="button" className="secundario" onClick={() => eliminar(b.id)}>
                Eliminar
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
