'use client';
/** HU-6.1 Mis citas: "Próximas" e "Historial" con estado, acciones y fecha límite calculadas en el servidor. */
import { useEffect, useState } from 'react';
import { api, irALogin } from '@/lib/api';
import { useSesion } from '@/lib/sesion';

interface Cita {
  id: string;
  codigo: string;
  estadoVisible: string;
  etiqueta: string | null;
  detalle: string | null;
  titulo: string;
  medico: string;
  sede: string;
  montoTexto: string;
  cancelacion: string | null;
  plazo: string | null;
  acciones: string[];
  especialidadId: string;
  sedeId: string;
}
interface Lista {
  pestana: string;
  citas: Cita[];
  pagina: number;
  totalPaginas: number;
  conteo: { proximas: number; historial: number };
  vacio: { mensaje: string; accion: string } | null;
}

const CANCELAR = ['Cancelar sin costo', 'Cancelar (sin reembolso)', 'Cancelar', 'Cancelar y recibir mi dinero'];
const REPROGRAMAR = ['Reprogramar', 'Elegir nuevo turno'];

/** HU-6.2: el monto a devolver se muestra antes de confirmar y se vuelve a comprobar al confirmar (AC-6.2-07). */
function PanelCancelar({ cita, onListo, onCerrar }: { cita: Cita; onListo: (mensaje: string) => void; onCerrar: () => void }) {
  const [cot, setCot] = useState<{ reembolso: number; texto: string } | null>(null);
  const [aviso, setAviso] = useState('');
  const [enviando, setEnviando] = useState(false);
  useEffect(() => {
    api.get<{ reembolso: number; texto: string; mensaje?: string }>(`/citas/${cita.id}/cancelacion`).then((r) => {
      if (r.ok) setCot(r.body);
      else setAviso(r.body?.mensaje ?? 'No se puede cancelar esta cita');
    });
  }, [cita.id]);
  async function confirmar() {
    if (!cot || enviando) return;
    setEnviando(true);
    const r = await api.post<{ mensaje?: string; reembolso?: number; texto?: string; codigo?: string }>(`/citas/${cita.id}/cancelar`, { montoMostrado: cot.reembolso });
    setEnviando(false);
    if (r.ok) return onListo(r.body.mensaje ?? 'Tu cita fue cancelada');
    if (r.body?.codigo === 'COTIZACION_CAMBIO' && typeof r.body.reembolso === 'number') {
      setCot({ reembolso: r.body.reembolso, texto: r.body.texto ?? '' });
      return setAviso(r.body.mensaje ?? '');
    }
    setAviso(r.body?.mensaje ?? 'No pudimos cancelar la cita');
  }
  return (
    <div role="dialog" aria-label="Cancelar cita" className="tarjeta">
      {cot && <p data-testid="cotizacion">{cot.texto}</p>}
      {aviso && (
        <div className="aviso aviso-error" role="alert">
          {aviso}
        </div>
      )}
      <div className="acciones">
        {cot && (
          <button type="button" disabled={enviando} onClick={confirmar}>
            {aviso ? 'Cancelar igual' : 'Confirmar cancelación'}
          </button>
        )}
        <button type="button" className="secundario" onClick={onCerrar}>
          No cancelar
        </button>
      </div>
    </div>
  );
}

export default function MisCitas() {
  const { yo } = useSesion(['paciente']);
  const [pestana, setPestana] = useState<'proximas' | 'historial'>('proximas');
  const [pagina, setPagina] = useState(1);
  const [lista, setLista] = useState<Lista | null>(null);
  const [cancelando, setCancelando] = useState<string | null>(null);
  const [aviso, setAviso] = useState('');
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!yo) return;
    api.get<Lista>(`/mis-citas?pestana=${pestana}&pagina=${pagina}`).then((r) => {
      if (r.status === 401) return irALogin();
      if (r.ok) setLista(r.body);
    });
  }, [yo, pestana, pagina, version]);

  if (!yo) return <h1>Mis citas</h1>;
  return (
    <>
      <h1>Mis citas</h1>
      <p>Hola {yo.nombres.split(' ')[0]}</p>
      {aviso && (
        <div className="aviso aviso-ok" role="status">
          {aviso}
        </div>
      )}
      {lista?.vacio ? (
        <div className="tarjeta">
          <p>{lista.vacio.mensaje}</p>
          <a className="boton" href="/buscar">
            {lista.vacio.accion}
          </a>
        </div>
      ) : (
        <>
          <div role="tablist" aria-label="Mis citas" className="acciones">
            {(['proximas', 'historial'] as const).map((p) => (
              <button
                key={p}
                type="button"
                role="tab"
                aria-selected={pestana === p}
                className={pestana === p ? '' : 'secundario'}
                onClick={() => {
                  setPestana(p);
                  setPagina(1);
                }}
              >
                {p === 'proximas' ? 'Próximas' : 'Historial'}
              </button>
            ))}
          </div>
          <section role="tabpanel" aria-label={pestana === 'proximas' ? 'Próximas' : 'Historial'}>
            {lista && lista.citas.length === 0 && <p>{pestana === 'proximas' ? 'No tienes citas próximas.' : 'Sin citas anteriores.'}</p>}
            <ul className="citas">
              {lista?.citas.map((c) => (
                <li key={c.id} className="tarjeta cita" data-codigo={c.codigo}>
                  <h2>{c.titulo}</h2>
                  <p>
                    {c.medico} · {c.sede}
                  </p>
                  <p>
                    <strong>{c.estadoVisible}</strong>
                    {c.etiqueta && <span className="etiqueta"> · {c.etiqueta}</span>}
                    {c.plazo && <span> · Plazo: {c.plazo}</span>}
                  </p>
                  {c.detalle && <p>{c.detalle}</p>}
                  {c.cancelacion && <p>{c.cancelacion}</p>}
                  <p className="ayuda">
                    {c.codigo} · {c.montoTexto}
                  </p>
                  {c.acciones.length > 0 && (
                    <div className="acciones" aria-label="Acciones">
                      {c.acciones.map((a) =>
                        REPROGRAMAR.includes(a) ? (
                          <a key={a} className="boton secundario" href={
                              a === 'Elegir nuevo turno'
                                ? `/buscar?reprogramar=${c.id}&especialidad=${c.especialidadId}&afectada=1`
                                : `/buscar?reprogramar=${c.id}&especialidad=${c.especialidadId}&sede=${c.sedeId}`
                            }>
                            {a}
                          </a>
                        ) : (
                          <button key={a} type="button" className="secundario" disabled={!CANCELAR.includes(a)} onClick={() => setCancelando(c.id)}>
                            {a}
                          </button>
                        ),
                      )}
                    </div>
                  )}
                  {cancelando === c.id && (
                    <PanelCancelar
                      cita={c}
                      onCerrar={() => setCancelando(null)}
                      onListo={(m) => {
                        setCancelando(null);
                        setAviso(m);
                        setVersion((v) => v + 1);
                      }}
                    />
                  )}
                </li>
              ))}
            </ul>
            {lista && lista.totalPaginas > 1 && (
              <nav aria-label="Páginas" className="acciones">
                <button type="button" className="secundario" disabled={pagina <= 1} onClick={() => setPagina(pagina - 1)}>
                  Página anterior
                </button>
                <span>
                  Página {lista.pagina} de {lista.totalPaginas}
                </span>
                <button type="button" className="secundario" disabled={pagina >= lista.totalPaginas} onClick={() => setPagina(pagina + 1)}>
                  Página siguiente
                </button>
              </nav>
            )}
          </section>
        </>
      )}
    </>
  );
}
