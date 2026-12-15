/**
 * Tiempo, zona de la sede y días hábiles (sección 6 del plan, RNF-015, RF-015, S-98).
 * Todo instante se maneja en UTC (Date) y se convierte a la zona IANA de la sede para mostrar o contar días.
 */

export const ZONA_POR_DEFECTO = 'America/Bogota';

/** Zona IANA del tipo Área/Ciudad reconocida por la base de datos de zonas (MSG-09). */
export function zonaValida(zona: unknown): boolean {
  if (typeof zona !== 'string' || !/^[A-Za-z_]+\/[A-Za-z_\/\-+0-9]+$/.test(zona)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zona });
    return true;
  } catch {
    return false;
  }
}

interface Partes {
  anio: number;
  mes: number;
  dia: number;
  hora: number;
  minuto: number;
  segundo: number;
  diaSemana: number; // 0 = domingo
}

export function partesEnZona(instante: Date, zona = ZONA_POR_DEFECTO): Partes {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: zona,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    weekday: 'short',
    hourCycle: 'h23',
  }).formatToParts(instante);
  const g = (t: string) => f.find((p) => p.type === t)!.value;
  const dias = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return {
    anio: +g('year'),
    mes: +g('month'),
    dia: +g('day'),
    hora: +g('hour'),
    minuto: +g('minute'),
    segundo: +g('second'),
    diaSemana: dias.indexOf(g('weekday')),
  };
}

/** "AAAA-MM-DD" de la fecha calendario en la zona de la sede. */
export function fechaSede(instante: Date, zona = ZONA_POR_DEFECTO): string {
  const p = partesEnZona(instante, zona);
  return `${p.anio}-${String(p.mes).padStart(2, '0')}-${String(p.dia).padStart(2, '0')}`;
}

/** Desfase de la zona respecto a UTC, en minutos, en un instante dado. */
function desfaseMin(instante: Date, zona: string): number {
  const p = partesEnZona(instante, zona);
  const comoUtc = Date.UTC(p.anio, p.mes - 1, p.dia, p.hora, p.minuto, p.segundo);
  return Math.round((comoUtc - Math.floor(instante.getTime() / 1000) * 1000) / 60000);
}

/** Instante UTC de una hora local de la sede ("AAAA-MM-DD", "HH:MM[:SS]"). */
export function instanteSede(fecha: string, hora: string, zona = ZONA_POR_DEFECTO): Date {
  const [a, m, d] = fecha.split('-').map(Number);
  const [h, mi, s = 0] = hora.split(':').map(Number);
  const local = Date.UTC(a, m - 1, d, h, mi, s);
  let t = local - desfaseMin(new Date(local), zona) * 60000;
  t = local - desfaseMin(new Date(t), zona) * 60000;
  return new Date(t);
}

/** Suma días a una fecha "AAAA-MM-DD". */
export function sumarDias(fecha: string, n: number): string {
  const [a, m, d] = fecha.split('-').map(Number);
  const dt = new Date(Date.UTC(a, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}

/** 0 = domingo ... 6 = sábado, para una fecha calendario. */
export function diaSemana(fecha: string): number {
  const [a, m, d] = fecha.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d)).getUTCDay();
}

/**
 * Fecha límite en días hábiles (RF-015, S-51, S-98 e): cuenta desde el día hábil siguiente
 * y vence al final del día N. Hábil = lunes a viernes sin festivos nacionales.
 */
export function sumarDiasHabiles(fecha: string, n: number, festivos: string[]): string {
  let f = fecha;
  let contados = 0;
  while (contados < n) {
    f = sumarDias(f, 1);
    const ds = diaSemana(f);
    if (ds !== 0 && ds !== 6 && !festivos.includes(f)) contados++;
  }
  return f;
}

/** Ventana de mantenimiento: domingo 00:00 a 04:00 de la sede (S-77). */
export function enMantenimiento(instante: Date, zona = ZONA_POR_DEFECTO): boolean {
  const p = partesEnZona(instante, zona);
  return p.diaSemana === 0 && p.hora < 4;
}

/**
 * Fin real de una ventana de duración `ms` que empieza en `inicio`, pausada durante
 * el mantenimiento de los domingos 00:00-04:00 (S-77, S-113).
 */
export function finVentanaConPausa(inicio: Date, ms: number, zona = ZONA_POR_DEFECTO): Date {
  let t = inicio.getTime();
  let restante = ms;
  const paso = 1000;
  // Avance por tramos: dentro del mantenimiento el tiempo no cuenta.
  while (restante > 0) {
    const ahora = new Date(t);
    if (enMantenimiento(ahora, zona)) {
      const p = partesEnZona(ahora, zona);
      const fin = instanteSede(fechaSede(ahora, zona), '04:00:00', zona);
      t = Math.max(fin.getTime(), t + paso);
      void p;
      continue;
    }
    // siguiente inicio de mantenimiento
    const proximo = proximoMantenimiento(ahora, zona).getTime();
    const tramo = Math.min(restante, proximo - t);
    t += tramo;
    restante -= tramo;
  }
  return new Date(t);
}

function proximoMantenimiento(desde: Date, zona: string): Date {
  let f = fechaSede(desde, zona);
  for (let i = 0; i < 8; i++) {
    if (diaSemana(f) === 0) {
      const ini = instanteSede(f, '00:00:00', zona);
      if (ini.getTime() > desde.getTime()) return ini;
    }
    f = sumarDias(f, 1);
  }
  return new Date(desde.getTime() + 8 * 86400000);
}
