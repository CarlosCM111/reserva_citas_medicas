/**
 * HU-2.3 Convenios EPS y HU-5.3 Cobertura en el resumen (RF-003, RF-014, S-10, S-27, S-36).
 * El copago se calcula una sola vez en el servidor, al validar la cobertura, y queda congelado en la retención:
 * el mismo valor llega al resumen, a la pasarela y al comprobante (AC-2.3-03, AC-5.3-08).
 */
import { fechaSede } from '@medireserva/dominio';
import { formatoCOP, msg, T } from '@medireserva/mensajes';
import { Db, uno } from '../infra/db';
import { documentoEnmascarado, documentoParaEps } from '../infra/eps';

export interface Convenio {
  id: string;
  eps_id: string;
  especialidad_id: string;
  sede_id: string | null;
  cubierta: boolean;
  tipo: 'porcentaje' | 'fijo';
  valor: string | number;
  requiere_autorizacion: boolean;
}

/**
 * Copago redondeado al peso, mitad hacia arriba, nunca mayor que la tarifa (AC-2.3-01).
 * El porcentaje admite dos decimales; se calcula en enteros para evitar errores de coma flotante.
 */
export function calcularCopago(tarifa: number, tipo: 'porcentaje' | 'fijo', valor: number | string): number {
  const v = Number(valor);
  if (tipo === 'fijo') return Math.min(Math.round(v), tarifa);
  const centesimas = Math.round(v * 100);
  return Math.min(Math.floor((tarifa * centesimas + 5000) / 10000), tarifa);
}

/** Convenio vigente de la EPS para la especialidad en la sede (el de la sede manda sobre el general). */
export async function convenioPara(db: Db, epsId: string, especialidadId: string, sedeId: string, fecha: string): Promise<Convenio | undefined> {
  return uno<Convenio>(
    db,
    `SELECT * FROM convenio_eps WHERE eps_id = $1 AND especialidad_id = $2 AND (sede_id = $3 OR sede_id IS NULL)
       AND vigente_desde <= $4 AND (vigente_hasta IS NULL OR vigente_hasta >= $4)
     ORDER BY (sede_id IS NULL), vigente_desde DESC LIMIT 1`,
    [epsId, especialidadId, sedeId, fecha],
  );
}

export interface DatosEpsPaciente {
  eps_id: string;
  eps: string;
  tipo_doc: string;
  documento: string;
}

export async function epsDelPaciente(db: Db, pacienteId: string): Promise<DatosEpsPaciente | undefined> {
  const u = await uno<{ eps_id: string | null; eps: string | null; tipo_doc: string | null; documento_original: string | null }>(
    db,
    `SELECT u.eps_id, e.nombre AS eps, u.tipo_doc, u.documento_original FROM usuario u LEFT JOIN eps e ON e.id = u.eps_id AND e.activa WHERE u.id = $1`,
    [pacienteId],
  );
  if (!u?.eps_id || !u.eps || !u.tipo_doc || !u.documento_original) return undefined;
  return { eps_id: u.eps_id, eps: u.eps, tipo_doc: u.tipo_doc, documento: documentoParaEps(u.tipo_doc, u.documento_original) };
}

/** ¿La EPS del paciente tiene convenio en esa sede? (AC-5.1-02: entonces se ofrece "Usar mi EPS"). */
/**
 * AC-5.1-02: "Usar mi EPS" solo si la EPS del paciente tiene convenio registrado para esa especialidad en la sede
 * (cubierta o no: si no la cubre, al elegirla se informa "no cubre", AC-2.3-02).
 */
async function hayConvenioEnSede(db: Db, epsId: string, especialidadId: string, sedeId: string, fecha: string): Promise<boolean> {
  const r = await uno<{ n: number }>(
    db,
    `SELECT count(*)::int AS n FROM convenio_eps WHERE eps_id = $1 AND especialidad_id = $2 AND (sede_id = $3 OR sede_id IS NULL)
       AND vigente_desde <= $4 AND (vigente_hasta IS NULL OR vigente_hasta >= $4)`,
    [epsId, especialidadId, sedeId, fecha],
  );
  return !!r?.n;
}

/** Bloque EPS del resumen de la retención. */
export async function infoEps(
  db: Db,
  r: { paciente_id: string; cobertura: string; monto: number; tarifa: number | null; eps_mensaje: string | null; eps_sin_respuesta: number; autorizacion: string | null },
  t: { especialidad_id: string; sede_id: string; zona: string },
  ahora: Date,
) {
  const tarifa = r.tarifa ?? r.monto;
  const coberturas: { clave: string; texto: string }[] = [{ clave: 'particular', texto: T.pagoParticular }];
  const p = await epsDelPaciente(db, r.paciente_id);
  const fecha = fechaSede(ahora, t.zona);
  if (!p || !(await hayConvenioEnSede(db, p.eps_id, t.especialidad_id, t.sede_id, fecha))) return { coberturas, eps: null };
  coberturas.push({ clave: 'eps', texto: T.usarEps });
  const conv = await convenioPara(db, p.eps_id, t.especialidad_id, t.sede_id, fecha);
  const seleccionada = r.cobertura !== 'particular';
  return {
    coberturas,
    eps: {
      nombre: p.eps,
      validaremos: T.validaremosAfiliacion(documentoEnmascarado(p.tipo_doc, p.documento)),
      requiereAutorizacion: !!conv?.requiere_autorizacion,
      seleccionada,
      autorizacion: r.autorizacion,
      copago: seleccionada ? r.monto : null,
      copagoTexto: seleccionada ? msg('MSG-19', { monto: formatoCOP(r.monto).replace(' COP', '') }) : null,
      mensaje: r.eps_mensaje,
      puedeReintentar: r.eps_mensaje === T.epsSinRespuestaReintentar,
      particular: T.pagarComoParticular(formatoCOP(tarifa)),
      tarifa,
    },
  };
}
