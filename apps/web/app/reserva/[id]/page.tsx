'use client';
/**
 * HU-5.1 Resumen de la cita y HU-5.2/5.4 pago con tarjeta.
 * La cuenta regresiva y la fecha límite vienen del servidor (S-59). La tarjeta va a los campos alojados
 * de la pasarela (aquí, el simulador detrás de /banco); MediReserva solo recibe el token (S-08).
 */
import { use, useCallback, useEffect, useRef, useState } from 'react';
import { api, irALogin, parametro, useHidratado } from '@/lib/api';
import { Aviso, Campo } from '@/componentes/ui';

interface Resumen {
  id: string;
  estado: string;
  mensaje: string | null;
  resumen: string;
  cancelacion: string;
  segundosRestantes: number;
  venceA: string;
  aviso3DS: string;
  coberturas: { clave: string; texto: string }[];
  cobertura: string;
  eps: {
    nombre: string;
    validaremos: string;
    requiereAutorizacion: boolean;
    seleccionada: boolean;
    copago: number | null;
    copagoTexto: string | null;
    mensaje: string | null;
    puedeReintentar: boolean;
    particular: string;
  } | null;
  intentosRestantes: number;
  pagoNoDisponible: string | null;
  pagoEnCurso: boolean;
  puedeCancelar: boolean;
  avisoProcesando: string | null;
  pago: { id: string; estado: string; mensaje: string | null; ultimos4: string | null } | null;
  cita: { id: string; codigo: string; estado: string; correo?: { texto: string; enlace: string | null; textoEnlace: string } | null } | null;
}

const mmss = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

export default function Reserva({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const hidratado = useHidratado();
  const [r, setR] = useState<Resumen | null>(null);
  const [restantes, setRestantes] = useState(0);
  const [prohibido, setProhibido] = useState(false);
  const [numero, setNumero] = useState('');
  const [vence, setVence] = useState('');
  const [cvv, setCvv] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState('');
  const [cercanos, setCercanos] = useState<{ id: string; fecha: string; hora: string }[]>([]);
  const [elegida, setElegida] = useState<'particular' | 'eps' | null>(null);
  const [autorizacion, setAutorizacion] = useState('');
  const [validando, setValidando] = useState(false);
  const llave = useRef<string | null>(null);

  const cargar = useCallback(async () => {
    const x = await api.get<Resumen>(`/retenciones/${id}`);
    if (x.status === 401) return irALogin();
    if (x.status === 403) return setProhibido(true);
    if (x.ok) {
      setR(x.body);
      setRestantes(x.body.segundosRestantes);
    }
  }, [id]);

  useEffect(() => {
    const pago = parametro('pago');
    (async () => {
      if (pago) {
        await api.post(`/pagos/${pago}/regreso`);
        window.history.replaceState(null, '', `/reserva/${id}`);
      }
      await cargar();
    })();
  }, [id, cargar]);

  // Cuenta regresiva local entre sincronizaciones con el servidor
  useEffect(() => {
    const t = setInterval(() => setRestantes((s) => (s > 0 ? s - 1 : 0)), 1000);
    return () => clearInterval(t);
  }, []);
  // Sincronización periódica: estado real del pago y de la retención
  useEffect(() => {
    if (!r) return;
    const enVuelo = r.pagoEnCurso;
    const t = setInterval(cargar, enVuelo ? 1500 : 5000);
    return () => clearInterval(t);
  }, [r, cargar]);
  useEffect(() => {
    if (r?.estado === 'activa' && restantes === 0 && !r.pagoEnCurso) cargar();
  }, [restantes, r, cargar]);

  async function pagar(ev: React.FormEvent) {
    ev.preventDefault();
    if (enviando) return;
    setError('');
    setCercanos([]);
    setEnviando(true);
    try {
      // randomUUID solo existe en contextos seguros (HTTPS o localhost); getRandomValues funciona en todos
      llave.current ??= Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
      const tk = await fetch('/banco/pasarela/tokens', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ numero, vence, cvv }) });
      if (!tk.ok) {
        setError('Revisa los datos de la tarjeta');
        return;
      }
      const { token } = (await tk.json()) as { token: string };
      const p = await api.post<{ estado: string; mensaje: string | null; urlDesafio?: string; cercanos?: any[] }>(`/retenciones/${id}/pagos`, { token, llave: llave.current });
      if (p.status === 401) return irALogin();
      if (p.ok && p.body.urlDesafio) {
        window.location.assign(p.body.urlDesafio);
        return;
      }
      if (!p.ok) {
        setError(p.body?.mensaje ?? 'No pudimos procesar el pago');
        if (p.body?.cercanos) setCercanos(p.body.cercanos);
      }
      llave.current = null;
      setNumero('');
      setVence('');
      setCvv('');
      await cargar();
    } finally {
      setEnviando(false);
    }
  }

  /** HU-5.3: la validación usa siempre el documento de la cuenta; el cliente no envía ningún documento. */
  async function usarEps() {
    if (validando) return;
    setError('');
    setValidando(true);
    try {
      const x = await api.post<Resumen & { mensaje?: string }>(`/retenciones/${id}/eps`, autorizacion ? { autorizacion } : {});
      if (x.status === 401) return irALogin();
      if (x.ok) setR(x.body);
      else setError(x.body?.mensaje ?? 'No pudimos validar tu EPS');
    } finally {
      setValidando(false);
    }
  }

  async function comoParticular() {
    setError('');
    const x = await api.post<Resumen & { mensaje?: string }>(`/retenciones/${id}/particular`);
    if (x.ok) {
      setR(x.body);
      setElegida('particular');
    } else setError(x.body?.mensaje ?? 'No pudimos cambiar la cobertura');
  }

  async function confirmarSinPago() {
    setError('');
    setEnviando(true);
    try {
      const x = await api.post<Resumen & { mensaje?: string }>(`/retenciones/${id}/confirmar`);
      if (x.ok) setR(x.body);
      else setError(x.body?.mensaje ?? 'No pudimos confirmar la cita');
    } finally {
      setEnviando(false);
    }
  }

  async function soltar(destino: string) {
    const x = await api.del<{ estado: string; mensaje?: string }>(`/retenciones/${id}`);
    if (!x.ok) return setError(x.body?.mensaje ?? 'No pudimos liberar el turno');
    window.location.assign(destino);
  }

  async function retenerOtro(turnoId: string) {
    const x = await api.post<{ id: string; mensaje?: string }>('/retenciones', { turnoId });
    if (x.ok) window.location.assign(`/reserva/${x.body.id}`);
    else setError(x.body?.mensaje ?? 'No pudimos apartar el turno');
  }

  if (prohibido) return <Aviso>No tienes permiso para realizar esta acción</Aviso>;
  if (!r) return <h1>Resumen de tu cita</h1>;

  const confirmada = r.cita?.estado === 'Confirmada';
  const verificacion = r.pago?.estado === 'En verificación';
  const activa = r.estado === 'activa';
  const conEps = r.cobertura !== 'particular';
  const opcion = elegida ?? (conEps || r.eps?.mensaje ? 'eps' : 'particular');
  const copagoCero = conEps && r.eps?.copago === 0;
  const formulario = activa && !r.pagoEnCurso && !confirmada && (opcion === 'particular' ? !conEps : conEps && !copagoCero);

  return (
    <>
      <h1>{confirmada ? 'Cita confirmada' : 'Resumen de tu cita'}</h1>
      <p className="tarjeta" data-testid="resumen">
        {r.resumen}
      </p>
      <p data-testid="cancelacion">{r.cancelacion}</p>

      {confirmada && (
        <div className="aviso aviso-ok" role="status">
          <p>Tu cita quedó confirmada</p>
          <p>
            Código de la cita: <strong data-testid="codigo">{r.cita!.codigo}</strong>
          </p>
          {r.cita!?.correo && (
            <p data-testid="aviso-correo">
              {r.cita!.correo.texto}
              {r.cita!.correo.enlace && (
                <>
                  {' · '}
                  <a href={r.cita!.correo.enlace} target="_blank" rel="noopener noreferrer">
                    {r.cita!.correo.textoEnlace}
                  </a>
                </>
              )}
            </p>
          )}
          <a href="/mis-citas">Ver mis citas</a>
        </div>
      )}
      {verificacion && (
        <div className="aviso aviso-info" role="status">
          {r.pago!.mensaje}
        </div>
      )}
      {!activa && !confirmada && !verificacion && (
        <div className="aviso aviso-error" role="alert">
          <p>{error || r.mensaje || 'Esta reserva ya no está activa'}</p>
          <a href="/buscar">Buscar otro turno</a>
        </div>
      )}

      {activa && !confirmada && (
        <>
          <p role="timer" aria-live="off" data-testid="cuenta-regresiva">
            Tiempo restante: {mmss(restantes)}
          </p>
          {r.mensaje && r.pago && <Aviso tipo={r.pagoEnCurso ? 'info' : 'error'}>{r.pago.mensaje ?? r.mensaje}</Aviso>}
          {r.pagoEnCurso && <Aviso tipo="info">{r.avisoProcesando}</Aviso>}
          {r.pagoNoDisponible && <Aviso tipo="info">{r.pagoNoDisponible}</Aviso>}
          <Aviso>{error}</Aviso>
          {!!cercanos.length && (
            <ul aria-label="Turnos más cercanos">
              {cercanos.map((t) => (
                <li key={t.id}>
                  <button type="button" className="secundario" onClick={() => retenerOtro(t.id)}>
                    {t.fecha} {t.hora}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <fieldset disabled={!hidratado || r.pagoEnCurso || validando}>
            <legend>Cobertura</legend>
            {r.coberturas.map((c) => (
              <label key={c.clave} className="politica">
                <input
                  type="radio"
                  name="cobertura"
                  value={c.clave}
                  checked={opcion === c.clave}
                  onChange={() => {
                    if (c.clave === 'particular') return comoParticular();
                    setElegida('eps');
                    if (!r.eps?.requiereAutorizacion && !conEps) usarEps();
                  }}
                />{' '}
                {c.texto}
              </label>
            ))}
          </fieldset>
          {opcion === 'eps' && r.eps && (
            <section aria-label="Cobertura EPS" className="tarjeta">
              <p>{r.eps.validaremos}</p>
              {r.eps.requiereAutorizacion && !conEps && (
                <form
                  aria-label="Autorización EPS"
                  onSubmit={(ev) => {
                    ev.preventDefault();
                    usarEps();
                  }}
                >
                  <Campo id="autorizacion" etiqueta="Número de autorización" valor={autorizacion} onCambio={setAutorizacion} />
                  <button type="submit" disabled={validando || !autorizacion.trim()}>
                    Validar autorización
                  </button>
                </form>
              )}
              {validando && <p role="status">Validando con tu EPS…</p>}
              {r.eps.mensaje && !validando && (
                <div className="aviso aviso-error" role="alert">
                  <p>{r.eps.mensaje}</p>
                  <div className="acciones">
                    {r.eps.puedeReintentar && (
                      <button type="button" className="secundario" onClick={usarEps}>
                        Reintentar
                      </button>
                    )}
                    <button type="button" onClick={comoParticular}>
                      {r.eps.particular}
                    </button>
                  </div>
                </div>
              )}
              {conEps && r.eps.copagoTexto && <p data-testid="copago">{r.eps.copagoTexto}</p>}
              {copagoCero && (
                <button type="button" disabled={enviando} onClick={confirmarSinPago}>
                  Confirmar cita
                </button>
              )}
            </section>
          )}
          {formulario && (
            <form onSubmit={pagar} aria-label="Pago con tarjeta">
              <fieldset className="sin-borde" disabled={!hidratado || enviando || !!r.pagoNoDisponible}>
                <p className="ayuda">{r.aviso3DS}</p>
                <p className="ayuda">Los datos de la tarjeta se envían directamente a la pasarela de pagos.</p>
                <Campo id="numero" etiqueta="Número de la tarjeta" valor={numero} onCambio={setNumero} inputMode="numeric" autoComplete="cc-number" />
                <div className="fila">
                  <Campo id="vence" etiqueta="Vencimiento (MM/AA)" valor={vence} onCambio={setVence} autoComplete="cc-exp" />
                  <Campo id="cvv" etiqueta="Código de seguridad" valor={cvv} onCambio={setCvv} inputMode="numeric" autoComplete="cc-csc" />
                </div>
                <p className="ayuda">Intentos restantes: {r.intentosRestantes}</p>
                <button type="submit">{conEps ? 'Pagar copago' : 'Pagar'}</button>
              </fieldset>
            </form>
          )}
          <div className="acciones">
            <button type="button" className="secundario" disabled={!r.puedeCancelar} onClick={() => soltar('/buscar')}>
              Volver
            </button>
            <button type="button" className="secundario" disabled={!r.puedeCancelar} onClick={() => soltar('/buscar')}>
              Cancelar
            </button>
          </div>
        </>
      )}
    </>
  );
}
