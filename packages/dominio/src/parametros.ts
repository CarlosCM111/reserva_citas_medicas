/**
 * Parámetros del sistema (sección 4 de la HU V6, RF-019, HU-2.5).
 * Cada componente de un parámetro compuesto es una clave propia: PAR-08a, PAR-22c, etc.
 */

export type Unidad = 'minutos' | 'horas' | 'segundos' | 'días' | '%' | 'intentos' | 'códigos' | 'peticiones' | 'entradas' | 'lista';

export interface DefParametro {
  clave: string;
  nombre: string;
  unidad: Unidad;
  defecto: number | number[];
  min?: number;
  max?: number;
  /** Valores admitidos exactos (por ejemplo PAR-08c). */
  admitidos?: number[];
  editable: boolean;
}

const d = (
  clave: string,
  nombre: string,
  unidad: Unidad,
  defecto: number | number[],
  min?: number,
  max?: number,
  extra: Partial<DefParametro> = {},
): DefParametro => ({ clave, nombre, unidad, defecto, min, max, editable: true, ...extra });

export const DEFINICIONES: DefParametro[] = [
  d('PAR-01', 'Duración de la retención', 'minutos', 10, 5, 20),
  d('PAR-02', 'Días por defecto del rango de búsqueda', 'días', 7, 1, 31),
  d('PAR-03', 'Horizonte máximo de reserva', 'días', 60, 7, 180),
  d('PAR-04', 'Antelación mínima para reservar', 'minutos', 60, 0, 2880),
  d('PAR-05a', 'Citas futuras activas por paciente', 'intentos', 3, 1, 10),
  d('PAR-05b', 'Citas por especialidad por día', 'intentos', 1, 1, 3),
  d('PAR-06', 'Retenciones simultáneas por paciente', 'intentos', 1, 1, 1, { editable: false }),
  d('PAR-07', 'Timeout de pasarela y EPS', 'segundos', 10, 5, 30),
  d('PAR-08a', 'Ventana de confirmación tardía', 'minutos', 30, 15, 60),
  d('PAR-08c', 'Frecuencia de consultas intermedias', 'horas', 6, undefined, undefined, { admitidos: [4, 6, 8, 12] }),
  d('PAR-09', 'Intentos de pago por retención', 'intentos', 3, 1, 5),
  d('PAR-10', 'Ventana de cancelación sin penalidad', 'horas', 24, 0, 72),
  d('PAR-11', 'Penalidad por cancelación tardía', '%', 100, 0, 100),
  d('PAR-12', 'Plazo máximo de reembolso', 'días', 10, 10, 10, { editable: false }),
  d('PAR-13', 'Reintentos de reembolso', 'intentos', 3, 0, 5),
  d('PAR-14', 'Reprogramaciones por cita', 'intentos', 1, 0, 3),
  d('PAR-15', 'Antelación mínima para reprogramar', 'horas', 24, 0, 72),
  d('PAR-16', 'Recordatorios (horas antes)', 'lista', [24, 2], 0, 3),
  d('PAR-17a', 'Plazo base en Reprogramación requerida', 'horas', 72, 24, 168),
  d('PAR-17b', 'Corte antes del turno original', 'horas', 2, 1, 6),
  d('PAR-19', 'Plazo para registrar asistencia', 'horas', 72, 24, 168),
  d('PAR-21umbral', 'Inasistencias para suspender', 'intentos', 3, 0, 10),
  d('PAR-21ventana', 'Ventana de inasistencias', 'días', 180, 30, 365),
  d('PAR-21suspension', 'Días de suspensión', 'días', 30, 1, 90),
  d('PAR-22a', 'Fallos antes del CAPTCHA', 'intentos', 3, 3, 10),
  d('PAR-22b', 'Reinicio del contador de fallos', 'minutos', 15, 5, 60),
  // Rango HU: 3 a 20 "y nunca menos que (a)"; por debajo de (a) responde V-06 (ejemplo de la HU-2.5 con alerta = 2)
  d('PAR-22c', 'Fallo que dispara la alerta', 'intentos', 5, 1, 20),
  d('PAR-23paciente', 'Inactividad de sesión del paciente', 'minutos', 30, 5, 60),
  d('PAR-23interno', 'Inactividad de sesión del personal', 'minutos', 15, 5, 60),
  d('PAR-24', 'Vigencia del enlace de recuperación', 'minutos', 30, 10, 60),
  d('PAR-25', 'Reintentos de notificación', 'intentos', 3, 0, 5),
  d('PAR-26', 'Resultados por página', 'entradas', 20, 10, 50),
  d('PAR-27vigencia', 'Vigencia del código del celular', 'minutos', 10, 5, 30),
  d('PAR-27intentos', 'Intentos del código del celular', 'intentos', 3, 3, 5),
  d('PAR-27reenvio', 'Espera para reenviar el código', 'segundos', 60, 30, 120),
  d('PAR-28ip', 'Búsquedas por minuto por IP', 'peticiones', 60, 10, 600),
  d('PAR-28usuario', 'Búsquedas por minuto por usuario', 'peticiones', 120, 10, 600),
  d('PAR-29', 'Antigüedad máxima de un webhook', 'minutos', 5, 1, 15),
  d('PAR-30ip', 'Registros por minuto por IP', 'peticiones', 10, 3, 60),
  d('PAR-30correo', 'Registros por correo al día', 'peticiones', 3, 1, 10),
  d('PAR-31', 'Duración máxima del desafío 3-D Secure', 'minutos', 5, 1, 10),
  d('PAR-32dia', 'Códigos por número al día', 'códigos', 5, 3, 10),
  d('PAR-32sms', 'SMS antes de ofrecer llamada', 'códigos', 2, 1, 3),
  d('PAR-33', 'Plazo útil mínimo en Reprogramación requerida', 'minutos', 60, 30, 360),
  d('PAR-34', 'Vigencia del cursor de paginación', 'minutos', 5, 1, 15),
  d('PAR-35registros', 'Registros por minuto por IP de sede', 'peticiones', 100, 20, 300),
  d('PAR-35busquedas', 'Búsquedas por minuto por IP de sede', 'peticiones', 600, 100, 2000),
];

export type Parametros = Record<string, number | number[]>;

export const POR_CLAVE: Record<string, DefParametro> = Object.fromEntries(DEFINICIONES.map((p) => [p.clave, p]));

export function parametrosPorDefecto(): Parametros {
  return Object.fromEntries(DEFINICIONES.map((p) => [p.clave, Array.isArray(p.defecto) ? [...p.defecto] : p.defecto]));
}

/** "55 min 10 s", "45 min", "40 min 30 s" */
export function formatoDuracionSegundos(seg: number): string {
  const m = Math.floor(seg / 60);
  const s = seg % 60;
  if (m === 0) return `${s} s`;
  return s ? `${m} min ${s} s` : `${m} min`;
}

export class ErrorParametros extends Error {
  constructor(
    public readonly mensaje: string,
    public readonly reglas: string[],
  ) {
    super(mensaje);
  }
}

export const MSG_29 = 'La frecuencia de las consultas intermedias debe ser de 4, 6, 8 o 12 horas';

/** Segundos mínimos de PAR-04 según V-01 y V-05. */
export function minimoPar04(p: Parametros) {
  const n = (k: string) => p[k] as number;
  const v01 = n('PAR-01') * 60 + n('PAR-31') * 60 + n('PAR-07');
  const v05 = v01 + n('PAR-08a') * 60;
  return { v01, v05 };
}

/**
 * Valida un guardado (uno o varios parámetros) sobre el conjunto resultante (S-72).
 * Lanza ErrorParametros con el texto literal de la HU-2.5. No modifica `actual`.
 */
export function validarCambios(actual: Parametros, cambios: Parametros): Parametros {
  const claves = Object.keys(cambios);
  if (claves.length === 0) throw new ErrorParametros('No hay cambios para guardar', []);
  const varios = claves.length > 1;
  // 1. Rango de cada componente
  for (const k of claves) {
    const def = POR_CLAVE[k];
    if (!def || !def.editable) throw new ErrorParametros(`El parámetro ${k} no se puede editar`, ['rango']);
    const v = cambios[k];
    if (def.admitidos) {
      if (typeof v !== 'number' || !def.admitidos.includes(v)) throw new ErrorParametros(MSG_29, ['rango']);
      continue;
    }
    if (def.unidad === 'lista') {
      const ok = Array.isArray(v) && v.length <= 3 && v.every((x) => Number.isInteger(x) && x > 0 && x <= 72);
      if (!ok) throw new ErrorParametros('Ingresa de 0 a 3 recordatorios en horas', ['rango']);
      continue;
    }
    if (typeof v !== 'number' || !Number.isInteger(v) || v < def.min! || v > def.max!) {
      const base = `${def.min} y ${def.max} ${def.unidad}`;
      throw new ErrorParametros(
        varios ? `El valor de ${k} debe estar entre ${base}. No se guardó ningún cambio` : `El valor debe estar entre ${base}`,
        ['rango'],
      );
    }
  }
  const nuevo: Parametros = { ...actual, ...cambios };
  const n = (k: string) => nuevo[k] as number;
  // 2. Invariantes (sección 4.2): V-01, V-05, V-02, V-06. V-03 es regresión; V-04 retirada.
  const { v01, v05 } = minimoPar04(nuevo);
  const p04 = n('PAR-04') * 60;
  const fallan: string[] = [];
  if (p04 < v01) fallan.push('V-01');
  if (p04 < v05) fallan.push('V-05');
  if (fallan.length) {
    throw new ErrorParametros(
      `Incumple ${fallan.join(' y ')}: PAR-04 debe ser al menos ${formatoDuracionSegundos(Math.max(v01, v05))}. No se guardó`,
      fallan,
    );
  }
  if (n('PAR-15') < n('PAR-10')) {
    throw new ErrorParametros(`PAR-15 debe ser mayor o igual que PAR-10 (${n('PAR-10')} h). No se guardó`, ['V-02']);
  }
  if (n('PAR-22c') < n('PAR-22a')) {
    throw new ErrorParametros('Incumple V-06: la alerta debe ser igual o posterior al CAPTCHA. No se guardó', ['V-06']);
  }
  return nuevo;
}

/** V-03 como prueba de regresión: con los rangos vigentes siempre se cumple. */
export function v03SiempreSeCumple(): boolean {
  return 2 * POR_CLAVE['PAR-07'].max! < POR_CLAVE['PAR-01'].min! * 60;
}

/** Horas de las consultas intermedias ancladas a las 02:00 (S-105). */
export function corridasIntermedias(frecuenciaHoras: number): string[] {
  const r: string[] = [];
  for (let h = 2; h < 26; h += frecuenciaHoras) r.push(`${String(h % 24).padStart(2, '0')}:00`);
  return r.sort();
}
