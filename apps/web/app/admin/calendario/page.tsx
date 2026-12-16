'use client';
/** HU-2.2 Tarifas y HU-2.4 festivos y cierres de sede. */
import { useEffect, useState } from 'react';
import { api, useHidratado } from '@/lib/api';
import { useSesion } from '@/lib/sesion';
import { Aviso, Campo } from '@/componentes/ui';

interface Catalogo {
  sedes: { id: string; nombre: string }[];
  especialidades: { id: string; nombre: string }[];
}
interface Tarifa {
  id: string;
  especialidad: string;
  sede: string;
  valorTexto: string;
  vigente_desde: string;
}

export default function Calendario() {
  const { yo, denegado } = useSesion(['admin_sede', 'admin_general']);
  const hidratado = useHidratado();
  const [cat, setCat] = useState<Catalogo | null>(null);
  const [tarifas, setTarifas] = useState<Tarifa[]>([]);
  const [esp, setEsp] = useState('');
  const [sede, setSede] = useState('');
  const [valor, setValor] = useState('');
  const [vigencia, setVigencia] = useState('');
  const [festivo, setFestivo] = useState('');
  const [nombreFestivo, setNombreFestivo] = useState('');
  const [cierreSede, setCierreSede] = useState('');
  const [cierreIni, setCierreIni] = useState('');
  const [cierreFin, setCierreFin] = useState('');
  const [msg, setMsg] = useState<{ tipo: 'ok' | 'error'; texto: string } | null>(null);
  /** HU-3.3: impacto de un cierre o festivo que afecta citas, pendiente de confirmar. */
  const [impacto, setImpacto] = useState<{ avisos: string[]; ruta: string; cuerpo: Record<string, unknown> } | null>(null);
  async function enviar(ruta: string, cuerpo: Record<string, unknown>, confirmar = false) {
    const r = await api.post(ruta, { ...cuerpo, confirmar });
    setImpacto(null);
    if (!r.ok && r.body?.codigo === 'CONFIRMAR_IMPACTO') return setImpacto({ avisos: r.body.avisos ?? [r.body.mensaje], ruta, cuerpo });
    resultado(r);
  }

  const cargar = () => api.get<Tarifa[]>('/tarifas').then((r) => r.ok && setTarifas(r.body));
  useEffect(() => {
    if (!yo) return;
    api.get<Catalogo>('/catalogo').then((r) => r.ok && setCat(r.body));
    cargar();
  }, [yo]);

  const resultado = (r: { ok: boolean; body: any }) => setMsg({ tipo: r.ok ? 'ok' : 'error', texto: r.body?.mensaje ?? (r.ok ? 'Guardado' : 'No se pudo guardar') });

  if (denegado) return <Aviso>No tienes permisos para ver esta página</Aviso>;
  const sedes = cat?.sedes.filter((s) => yo?.rol === 'admin_general' || yo?.sedes.includes(s.id)) ?? [];
  return (
    <>
      <h1>Tarifas, festivos y cierres</h1>
      {msg && <Aviso tipo={msg.tipo}>{msg.texto}</Aviso>}
      {yo?.rol === 'admin_general' && (
        <form
          aria-label="Nueva tarifa"
          onSubmit={async (e) => {
            e.preventDefault();
            const r = await api.post('/tarifas', { especialidadId: esp, sedeId: sede, valor, vigenteDesde: vigencia });
            resultado(r);
            if (r.ok) cargar();
          }}
        >
          <fieldset className="sin-borde" disabled={!hidratado}>
            <h2>Tarifa particular</h2>
            <div className="fila">
              <div className="campo">
                <label htmlFor="t-esp">Especialidad</label>
                <select id="t-esp" value={esp} onChange={(e) => setEsp(e.target.value)}>
                  <option value="">Selecciona</option>
                  {cat?.especialidades.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.nombre}
                    </option>
                  ))}
                </select>
              </div>
              <div className="campo">
                <label htmlFor="t-sede">Sede</label>
                <select id="t-sede" value={sede} onChange={(e) => setSede(e.target.value)}>
                  <option value="">Selecciona</option>
                  {cat?.sedes.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.nombre}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="fila">
              <Campo id="t-valor" etiqueta="Valor en COP" valor={valor} onCambio={setValor} inputMode="numeric" />
              <Campo id="t-vigencia" etiqueta="Vigente desde" tipo="date" valor={vigencia} onCambio={setVigencia} />
            </div>
            <button type="submit">Guardar tarifa</button>
          </fieldset>
        </form>
      )}
      <table>
        <caption className="ayuda">Tarifas registradas</caption>
        <thead>
          <tr>
            <th scope="col">Especialidad</th>
            <th scope="col">Sede</th>
            <th scope="col">Valor</th>
            <th scope="col">Vigente desde</th>
          </tr>
        </thead>
        <tbody>
          {tarifas.map((t) => (
            <tr key={t.id}>
              <td>{t.especialidad}</td>
              <td>{t.sede}</td>
              <td>{t.valorTexto}</td>
              <td>{t.vigente_desde}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {yo?.rol === 'admin_general' && (
        <form
          aria-label="Nuevo festivo"
          onSubmit={async (e) => {
            e.preventDefault();
            await enviar('/festivos', { fecha: festivo, nombre: nombreFestivo });
          }}
        >
          <fieldset className="sin-borde" disabled={!hidratado}>
            <h2>Festivo nacional</h2>
            <div className="fila">
              <Campo id="f-fecha" etiqueta="Fecha" tipo="date" valor={festivo} onCambio={setFestivo} />
              <Campo id="f-nombre" etiqueta="Nombre" valor={nombreFestivo} onCambio={setNombreFestivo} />
            </div>
            <button type="submit">Guardar festivo</button>
          </fieldset>
        </form>
      )}
      {impacto && (
        <div role="dialog" aria-modal="true" aria-label="Confirmar cambio de calendario" className="tarjeta">
          <h2>Confirmar</h2>
          <ul>
            {impacto.avisos.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
          <div className="acciones">
            <button type="button" onClick={() => enviar(impacto.ruta, impacto.cuerpo, true)}>
              Confirmar y notificar
            </button>
            <button type="button" className="secundario" onClick={() => setImpacto(null)}>
              No guardar
            </button>
          </div>
        </div>
      )}
      <form
        aria-label="Nuevo cierre de sede"
        onSubmit={async (e) => {
          e.preventDefault();
          await enviar('/cierres', { sedeId: cierreSede, inicio: cierreIni, fin: cierreFin });
        }}
      >
        <fieldset className="sin-borde" disabled={!hidratado}>
          <h2>Cierre de sede</h2>
          <div className="campo">
            <label htmlFor="c-sede">Sede</label>
            <select id="c-sede" value={cierreSede} onChange={(e) => setCierreSede(e.target.value)}>
              <option value="">Selecciona</option>
              {sedes.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.nombre}
                </option>
              ))}
            </select>
          </div>
          <div className="fila">
            <Campo id="c-inicio" etiqueta="Desde" tipo="datetime-local" valor={cierreIni} onCambio={setCierreIni} />
            <Campo id="c-fin" etiqueta="Hasta" tipo="datetime-local" valor={cierreFin} onCambio={setCierreFin} />
          </div>
          <button type="submit">Guardar cierre</button>
        </fieldset>
      </form>
    </>
  );
}
