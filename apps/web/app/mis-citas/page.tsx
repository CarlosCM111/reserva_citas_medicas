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
}
interface Lista {
  pestana: string;
  citas: Cita[];
  pagina: number;
  totalPaginas: number;
  conteo: { proximas: number; historial: number };
  vacio: { mensaje: string; accion: string } | null;
}

export default function MisCitas() {
  const { yo } = useSesion(['paciente']);
  const [pestana, setPestana] = useState<'proximas' | 'historial'>('proximas');
  const [pagina, setPagina] = useState(1);
  const [lista, setLista] = useState<Lista | null>(null);

  useEffect(() => {
    if (!yo) return;
    api.get<Lista>(`/mis-citas?pestana=${pestana}&pagina=${pagina}`).then((r) => {
      if (r.status === 401) return irALogin();
      if (r.ok) setLista(r.body);
    });
  }, [yo, pestana, pagina]);

  if (!yo) return <h1>Mis citas</h1>;
  return (
    <>
      <h1>Mis citas</h1>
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
                      {c.acciones.map((a) => (
                        <button key={a} type="button" className="secundario" disabled title="Disponible en el siguiente incremento">
                          {a}
                        </button>
                      ))}
                    </div>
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
