'use client';
import { useEffect, useMemo, useState } from 'react';
import { api, parametro } from '@/lib/api';
import { useSesion } from '@/lib/sesion';
import { Aviso } from '@/componentes/ui';

const DIAS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
interface Catalogo {
  sedes: { id: string; nombre: string }[];
  especialidades: { id: string; nombre: string }[];
  medicos: { id: string; nombre: string; combinaciones: { especialidadId: string; sedeId: string }[] }[];
}
interface Plantilla {
  sede_id: string;
  especialidad_id: string;
  duracion: number;
  vigente_desde: string;
  version: number;
  franjas: { diaSemana: number; inicio: string; fin: string }[];
}
type Franja = { activo: boolean; inicio: string; fin: string };

export default function Horario() {
  const { yo } = useSesion(['medico', 'admin_sede', 'admin_general']);
  const [cat, setCat] = useState<Catalogo | null>(null);
  const [medicoId, setMedicoId] = useState('');
  const [combo, setCombo] = useState('');
  const [duracion, setDuracion] = useState('20');
  const [vigencia, setVigencia] = useState('');
  const [version, setVersion] = useState<number | undefined>(undefined);
  const [franjas, setFranjas] = useState<Franja[]>(DIAS.map(() => ({ activo: false, inicio: '08:00', fin: '12:00' })));
  const [aviso, setAviso] = useState<{ t: 'ok' | 'error'; m: string } | null>(null);

  useEffect(() => {
    if (!yo) return;
    setMedicoId(parametro('medico') ?? yo.medicoId ?? '');
    api.get<Catalogo>('/catalogo').then((r) => setCat(r.body));
  }, [yo]);

  const medico = useMemo(() => cat?.medicos.find((m) => m.id === medicoId), [cat, medicoId]);
  useEffect(() => {
    if (medico && !combo && medico.combinaciones.length) {
      // Por defecto, la combinación que ya tiene plantilla (si no, la primera)
      api.get<Plantilla[]>(`/agenda/${medico.id}/plantillas`).then((r) => {
        const p = r.ok ? r.body.find((x) => medico.combinaciones.some((c) => c.sedeId === x.sede_id && c.especialidadId === x.especialidad_id)) : undefined;
        const c = medico.combinaciones[0];
        setCombo(p ? `${p.sede_id}|${p.especialidad_id}` : `${c.sedeId}|${c.especialidadId}`);
      });
    }
  }, [medico, combo]);

  useEffect(() => {
    if (!medicoId || !combo) return;
    const [sede, esp] = combo.split('|');
    api.get<Plantilla[]>(`/agenda/${medicoId}/plantillas`).then((r) => {
      const p = r.ok ? r.body.find((x) => x.sede_id === sede && x.especialidad_id === esp) : undefined;
      setVersion(p?.version);
      if (p) {
        setDuracion(String(p.duracion));
        setVigencia(String(p.vigente_desde).slice(0, 10));
        setFranjas(DIAS.map((_, i) => {
          const f = p.franjas.find((x) => x.diaSemana === i);
          return f ? { activo: true, inicio: f.inicio, fin: f.fin } : { activo: false, inicio: '08:00', fin: '12:00' };
        }));
      }
    });
  }, [medicoId, combo]);

  const guardar = async (e: React.FormEvent) => {
    e.preventDefault();
    const [sedeId, especialidadId] = combo.split('|');
    const r = await api.put(`/agenda/${medicoId}/plantilla`, {
      sedeId,
      especialidadId,
      duracion: Number(duracion),
      vigenteDesde: vigencia || undefined,
      version,
      franjas: franjas.map((f, i) => ({ diaSemana: i, inicio: f.inicio, fin: f.fin, activo: f.activo })).filter((f) => f.activo).map(({ activo: _a, ...f }) => f),
    });
    if (r.ok) {
      setAviso({ t: 'ok', m: r.body.mensaje });
      setVersion(r.body.version ?? (version ?? 0) + 1);
    } else setAviso({ t: 'error', m: r.body?.mensaje });
  };

  const nombre = (id: string, lista?: { id: string; nombre: string }[]) => lista?.find((x) => x.id === id)?.nombre ?? '';
  return (
    <>
      <h1>Horario semanal</h1>
      {yo && yo.rol !== 'medico' && cat && (
        <div className="campo">
          <label htmlFor="medico">Médico</label>
          <select id="medico" value={medicoId} onChange={(e) => { setMedicoId(e.target.value); setCombo(''); }}>
            <option value="">Selecciona un médico</option>
            {cat.medicos.map((m) => (
              <option key={m.id} value={m.id}>{m.nombre}</option>
            ))}
          </select>
        </div>
      )}
      {medico && yo?.rol === 'medico' && <p>{medico.nombre}</p>}
      {aviso && <Aviso tipo={aviso.t}>{aviso.m}</Aviso>}
      {medico && (
        <form onSubmit={guardar}>
          <div className="campo">
            <label htmlFor="combo">Sede y especialidad</label>
            <select id="combo" value={combo} onChange={(e) => setCombo(e.target.value)}>
              {medico.combinaciones.map((c) => (
                <option key={`${c.sedeId}|${c.especialidadId}`} value={`${c.sedeId}|${c.especialidadId}`}>
                  {nombre(c.sedeId, cat?.sedes)} · {nombre(c.especialidadId, cat?.especialidades)}
                </option>
              ))}
            </select>
          </div>
          <div className="fila">
            <div className="campo">
              <label htmlFor="duracion">Duración del turno (minutos)</label>
              <input id="duracion" type="number" value={duracion} onChange={(e) => setDuracion(e.target.value)} />
            </div>
            <div className="campo">
              <label htmlFor="vigencia">Vigente desde</label>
              <input id="vigencia" type="date" value={vigencia} onChange={(e) => setVigencia(e.target.value)} />
            </div>
          </div>
          <div className="dias">
            {DIAS.map((d, i) => (
              <fieldset key={d}>
                <legend>
                  <label>
                    <input type="checkbox" checked={franjas[i].activo} onChange={(e) => setFranjas(franjas.map((f, j) => (j === i ? { ...f, activo: e.target.checked } : f)))} /> {d}
                  </label>
                </legend>
                <div className="fila">
                  <div className="campo">
                    <label htmlFor={`inicio-${i}`}>Inicio del {d.toLowerCase()}</label>
                    <input id={`inicio-${i}`} type="time" step={300} value={franjas[i].inicio} onChange={(e) => setFranjas(franjas.map((f, j) => (j === i ? { ...f, inicio: e.target.value } : f)))} />
                  </div>
                  <div className="campo">
                    <label htmlFor={`fin-${i}`}>Fin del {d.toLowerCase()}</label>
                    <input id={`fin-${i}`} type="time" step={300} value={franjas[i].fin} onChange={(e) => setFranjas(franjas.map((f, j) => (j === i ? { ...f, fin: e.target.value } : f)))} />
                  </div>
                </div>
              </fieldset>
            ))}
          </div>
          <button type="submit">Guardar horario</button>
        </form>
      )}
    </>
  );
}
