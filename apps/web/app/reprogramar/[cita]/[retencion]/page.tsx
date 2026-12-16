'use client';
/**
 * HU-6.3 Reprogramar mi cita: confirmar el cambio al turno retenido. El intercambio es atómico en el servidor
 * y conserva el código, el pago y el precio de la cita (S-42).
 */
import { use, useEffect, useState } from 'react';
import { api, irALogin, useHidratado } from '@/lib/api';
import { Aviso } from '@/componentes/ui';

interface Datos {
  original: { codigo: string; fecha: string; hora: string; medico: string; especialidad: string; sede: string };
  nuevo: { estado: string; mensaje: string | null; resumen: string; segundosRestantes: number };
}
interface Hecho {
  codigo: string;
  correo?: { texto: string; enlace: string | null; textoEnlace: string } | null;
  etiqueta: string | null;
  mensaje: string;
  fecha: string;
  hora: string;
  medico: string;
}

const mmss = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

export default function Reprogramar({ params }: { params: Promise<{ cita: string; retencion: string }> }) {
  const { cita, retencion } = use(params);
  const hidratado = useHidratado();
  const [d, setD] = useState<Datos | null>(null);
  const [restantes, setRestantes] = useState(0);
  const [error, setError] = useState('');
  const [hecho, setHecho] = useState<Hecho | null>(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    api.get<Datos & { mensaje?: string }>(`/citas/${cita}/reprogramacion/${retencion}`).then((r) => {
      if (r.status === 401) return irALogin();
      if (!r.ok) return setError(r.body?.mensaje ?? 'No tienes permiso para realizar esta acción');
      setD(r.body);
      setRestantes(r.body.nuevo.segundosRestantes);
    });
  }, [cita, retencion]);
  useEffect(() => {
    const t = setInterval(() => setRestantes((s) => (s > 0 ? s - 1 : 0)), 1000);
    return () => clearInterval(t);
  }, []);

  async function confirmar() {
    if (enviando) return;
    setEnviando(true);
    setError('');
    const r = await api.post<Hecho & { mensaje?: string }>(`/citas/${cita}/reprogramacion/confirmar`, { retencionId: retencion });
    setEnviando(false);
    if (r.status === 401) return irALogin();
    if (r.ok) return setHecho(r.body);
    setError(r.body?.mensaje ?? 'No pudimos reprogramar la cita. Tu cita original se mantiene');
  }

  async function volver() {
    await api.del(`/retenciones/${retencion}`);
    window.location.assign('/mis-citas');
  }

  if (hecho) {
    return (
      <>
        <h1>{hecho.etiqueta ? 'Cita reprogramada' : 'Nuevo turno confirmado'}</h1>
        <div className="aviso aviso-ok" role="status">
          <p>{hecho.mensaje}</p>
          <p>
            Código de la cita: <strong data-testid="codigo">{hecho.codigo}</strong>{hecho.etiqueta ? ` · ${hecho.etiqueta}` : ''}
          </p>
          <p>
            Nueva fecha: {hecho.fecha} a las {hecho.hora} con {hecho.medico}
          </p>
          {hecho?.correo && (
            <p data-testid="aviso-correo">
              {hecho.correo.texto}
              {hecho.correo.enlace && (
                <>
                  {' · '}
                  <a href={hecho.correo.enlace} target="_blank" rel="noopener noreferrer">
                    {hecho.correo.textoEnlace}
                  </a>
                </>
              )}
            </p>
          )}
          <a href="/mis-citas">Ver mis citas</a>
        </div>
      </>
    );
  }
  return (
    <>
      <h1>Reprogramar cita</h1>
      {d && (
        <>
          <section className="tarjeta" aria-label="Cita actual">
            <h2>Cita actual</h2>
            <p>
              {d.original.codigo} · {d.original.especialidad} · {d.original.medico} · {d.original.sede} · {d.original.fecha} {d.original.hora}
            </p>
          </section>
          <section className="tarjeta" aria-label="Nuevo turno">
            <h2>Nuevo turno</h2>
            <p data-testid="resumen">{d.nuevo.resumen}</p>
            {d.nuevo.estado === 'activa' && (
              <p role="timer" aria-live="off">
                Tiempo restante: {mmss(restantes)}
              </p>
            )}
          </section>
        </>
      )}
      <Aviso>{error || (d && d.nuevo.estado !== 'activa' ? d.nuevo.mensaje ?? 'Esta reserva ya no está activa' : '')}</Aviso>
      <div className="acciones">
        <button type="button" disabled={!hidratado || !d || enviando || d.nuevo.estado !== 'activa' || !!error} onClick={confirmar}>
          Confirmar cambio
        </button>
        <button type="button" className="secundario" onClick={volver}>
          Volver a mis citas
        </button>
      </div>
    </>
  );
}
