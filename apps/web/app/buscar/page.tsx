'use client';
/**
 * HU-4.1 Buscar turnos disponibles y HU-4.2 seleccionar un turno.
 * Un visitante sin sesión puede buscar; al elegir un turno inicia sesión y se retiene ese mismo turno (TC-4.2-13).
 */
import { useEffect, useState } from 'react';
import { api, parametro, useHidratado } from '@/lib/api';
import { Aviso } from '@/componentes/ui';

interface Catalogo {
  sedes: { id: string; nombre: string; activa: boolean }[];
  especialidades: { id: string; nombre: string; activa: boolean }[];
}
interface Turno {
  id: string;
  hora: string;
}
interface Entrada {
  clave: string;
  etiqueta: string;
  zona: string;
  dias: { fecha: string; texto: string; cantidad: number; turnos?: Turno[] }[];
}
interface Resultado {
  entradas: Entrada[];
  pagina: number;
  totalPaginas: number;
  cursor: string;
  siguiente: string | null;
  anterior: string | null;
  aviso: string | null;
  notas: string[];
  rango?: string | null;
  zona: string;
  vacio?: { mensaje: string; fecha: string | null };
}

export default function Buscar() {
  const hidratado = useHidratado();
  const [cat, setCat] = useState<Catalogo | null>(null);
  const [especialidad, setEspecialidad] = useState('');
  const [sede, setSede] = useState('');
  const [medico, setMedico] = useState('');
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [res, setRes] = useState<Resultado | null>(null);
  const [error, setError] = useState('');
  const [errorServicio, setErrorServicio] = useState(false);
  const [cargando, setCargando] = useState(false);
  const [abiertos, setAbiertos] = useState<Record<string, Turno[]>>({});
  const [retencion, setRetencion] = useState<{ mensaje: string; cercanos?: { id: string; fecha: string; hora: string }[] } | null>(null);

  useEffect(() => {
    api.get<Catalogo>('/catalogo').then((r) => {
      if (!r.ok) return;
      setCat(r.body);
      const e = parametro('especialidad');
      const s = parametro('sede');
      const d = parametro('desde');
      const h = parametro('hasta');
      const m = parametro('medico');
      if (e) setEspecialidad(e);
      if (s) setSede(s);
      if (d) setDesde(d);
      if (h) setHasta(h);
      if (m) setMedico(m);
      if (e) buscar({ especialidadId: e, sedeId: s ?? '', desde: d ?? '', hasta: h ?? '', medico: m ?? '' });
      const turno = parametro('turno');
      if (turno) retener(turno);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function buscar(f: { especialidadId: string; sedeId: string; desde: string; hasta: string; medico: string }, cursor?: string) {
    setError('');
    setErrorServicio(false);
    // Una búsqueda nueva descarta el aviso del turno que no se pudo apartar (era de los resultados anteriores)
    if (!cursor) setRetencion(null);
    setCargando(true);
    setAbiertos({});
    const qs = new URLSearchParams();
    if (cursor) qs.set('cursor', cursor);
    for (const [k, v] of Object.entries(f)) if (v) qs.set(k, v);
    const r = await api.get<Resultado & { mensaje?: string }>(`/busqueda?${qs.toString()}`);
    setCargando(false);
    if (r.ok) return setRes(r.body);
    setRes(null);
    if (r.status >= 500 || r.status === 0 || !r.body?.mensaje) return setErrorServicio(true);
    setError(r.body.mensaje);
  }

  const filtros = () => ({ especialidadId: especialidad, sedeId: sede, desde, hasta, medico });

  async function retener(turnoId: string) {
    setRetencion(null);
    // HU-6.3: en una reprogramación se retiene el nuevo turno para la cita existente
    const rep = parametro('reprogramar');
    if (rep) {
      const x = await api.post<{ id: string; mensaje?: string; cercanos?: { id: string; fecha: string; hora: string }[] }>(`/citas/${rep}/reprogramacion/retener`, { turnoId });
      if (x.ok) return window.location.assign(`/reprogramar/${rep}/${x.body.id}`);
      return setRetencion({ mensaje: x.body?.mensaje ?? 'No pudimos apartar el turno', cercanos: x.body?.cercanos });
    }
    const r = await api.post<{ id: string; mensaje?: string; cercanos?: { id: string; fecha: string; hora: string }[] }>('/retenciones', { turnoId });
    if (r.status === 401) {
      const u = new URL(window.location.href);
      u.searchParams.set('turno', turnoId);
      return window.location.assign(`/login?volver=${encodeURIComponent(u.pathname + u.search)}`);
    }
    if (r.ok) return window.location.assign(`/reserva/${r.body.id}`);
    setRetencion({ mensaje: r.body?.mensaje ?? 'No pudimos apartar el turno', cercanos: r.body?.cercanos });
  }

  async function abrirDia(e: Entrada, fecha: string) {
    const r = await api.get<{ turnos: Turno[] }>(`/busqueda/dia?cursor=${encodeURIComponent(res!.cursor)}&entrada=${encodeURIComponent(e.clave)}&fecha=${fecha}`);
    setAbiertos((a) => ({ ...a, [`${e.clave}|${fecha}`]: r.ok ? r.body.turnos : [] }));
  }

  const nombre = (lista: { id: string; nombre: string }[] | undefined, id: string) => lista?.find((x) => x.id === id)?.nombre;

  return (
    <>
      <h1>Buscar turnos</h1>
      {hidratado && parametro('reprogramar') && (
        <p className="aviso aviso-info" role="status">
          {parametro('afectada') ? 'Elige el nuevo turno para tu cita (misma especialidad, cualquier sede)' : 'Elige el nuevo turno para tu cita (misma sede y especialidad)'}
        </p>
      )}
      <form
        aria-label="Buscar turnos"
        onSubmit={(ev) => {
          ev.preventDefault();
          buscar(filtros());
        }}
      >
        <fieldset className="sin-borde" disabled={!hidratado}>
          <div className="fila">
            <div className="campo">
              <label htmlFor="especialidad">Especialidad</label>
              <select id="especialidad" value={especialidad} onChange={(e) => setEspecialidad(e.target.value)}>
                <option value="">Selecciona</option>
                {cat?.especialidades.filter((e) => e.activa).map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.nombre}
                  </option>
                ))}
              </select>
            </div>
            <div className="campo">
              <label htmlFor="sede">Sede</label>
              <select id="sede" value={sede} onChange={(e) => setSede(e.target.value)}>
                <option value="">Todas las sedes</option>
                {cat?.sedes.filter((s) => s.activa).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.nombre}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="campo">
            <label htmlFor="medico">Médico (opcional)</label>
            <input id="medico" value={medico} onChange={(e) => setMedico(e.target.value)} autoComplete="off" />
          </div>
          <div className="fila">
            <div className="campo">
              <label htmlFor="desde">Desde</label>
              <input id="desde" type="date" value={desde} onChange={(e) => setDesde(e.target.value)} />
            </div>
            <div className="campo">
              <label htmlFor="hasta">Hasta</label>
              <input id="hasta" type="date" value={hasta} onChange={(e) => setHasta(e.target.value)} />
            </div>
          </div>
          <p className="nota">Las fechas son opcionales: sin fecha inicial se busca desde hoy y sin fecha final se completa el rango por defecto (7 días). Puedes buscar hasta 31 días a la vez.</p>
          <button type="submit">Buscar</button>
        </fieldset>
      </form>

      {retencion && (
        <div className="aviso aviso-error" role="alert">
          <p>{retencion.mensaje}</p>
          {!!retencion.cercanos?.length && (
            <ul aria-label="Turnos más cercanos">
              {retencion.cercanos.map((t) => (
                <li key={t.id}>
                  <button type="button" className="secundario" onClick={() => retener(t.id)}>
                    {t.fecha} {t.hora}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <Aviso>{error}</Aviso>
      {errorServicio && (
        <div className="aviso aviso-error" role="alert">
          <p>No pudimos cargar los turnos. Inténtalo de nuevo</p>
          <button type="button" onClick={() => buscar(filtros())}>
            Reintentar
          </button>
        </div>
      )}
      {cargando && <p role="status">Buscando turnos…</p>}

      {res && (
        <section aria-label="Resultados">
          {res.rango && <p className="nota" data-testid="rango">{res.rango}</p>}
          {res.aviso && <Aviso tipo="info">{res.aviso}</Aviso>}
          {res.notas.map((n) => (
            <p key={n} className="nota">
              {n}
            </p>
          ))}
          {res.vacio && (
            <div className="aviso aviso-info" role="status">
              <p>{res.vacio.mensaje}</p>
              {res.vacio.fecha && (
                <button
                  type="button"
                  onClick={() => {
                    setDesde(res.vacio!.fecha!);
                    setHasta('');
                    buscar({ ...filtros(), desde: res.vacio!.fecha!, hasta: '' });
                  }}
                >
                  Ir a esa fecha
                </button>
              )}
            </div>
          )}
          <p className="ayuda">{res.zona}</p>
          <ol className="entradas">
            {res.entradas.map((e) => (
              <li key={e.clave} className="tarjeta entrada">
                <h2>{e.etiqueta}</h2>
                {e.dias.map((d, i) => {
                  const turnos = i === 0 ? d.turnos : abiertos[`${e.clave}|${d.fecha}`];
                  return (
                    <details key={d.fecha} open={i === 0} onToggle={(ev) => (ev.currentTarget.open && i > 0 && !turnos ? abrirDia(e, d.fecha) : undefined)}>
                      <summary>
                        {d.texto} · {d.cantidad} {d.cantidad === 1 ? 'turno' : 'turnos'}
                      </summary>
                      <ul className="turnos" aria-label={`Turnos del ${d.texto}`}>
                        {(turnos ?? []).map((t) => (
                          <li key={t.id}>
                            <button type="button" className="turno" onClick={() => retener(t.id)} aria-label={`${t.hora} Disponible`}>
                              <span aria-hidden="true">✓ </span>
                              {t.hora} <span className="ayuda">Disponible</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </details>
                  );
                })}
              </li>
            ))}
          </ol>
          {res.totalPaginas > 1 && (
            <nav aria-label="Páginas" className="acciones">
              {res.anterior && (
                <button type="button" className="secundario" onClick={() => buscar(filtros(), res.anterior!)}>
                  Página anterior
                </button>
              )}
              <span>
                Página {res.pagina} de {res.totalPaginas}
              </span>
              {res.siguiente && (
                <button type="button" className="secundario" onClick={() => buscar(filtros(), res.siguiente!)}>
                  Página siguiente
                </button>
              )}
            </nav>
          )}
          {nombre(cat?.especialidades, especialidad) && <p className="ayuda">Especialidad: {nombre(cat?.especialidades, especialidad)}</p>}
        </section>
      )}
    </>
  );
}
