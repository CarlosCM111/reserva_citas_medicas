/**
 * Plantillas de horario y generación de turnos (HU-3.1, RF-007, PAR-18, PAR-03, S-28).
 */
import { diaSemana, instanteSede, sumarDias } from './tiempo';

export interface FranjaPlantilla {
  /** 0 = domingo ... 6 = sábado */
  diaSemana: number;
  inicio: string; // "HH:MM"
  fin: string; // "HH:MM"
}

export const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

export function aMinutos(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

export function deMinutos(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}

export type ErrorPlantilla = 'duracionRango' | 'duracionMultiplo' | 'horasMultiplo' | 'finPosterior' | 'formato';

export function validarFranja(f: FranjaPlantilla, duracion: number): ErrorPlantilla | null {
  if (!Number.isInteger(duracion) || duracion < 10 || duracion > 120) {
    if (Number.isInteger(duracion) && duracion % 5 !== 0 && duracion > 10 && duracion < 120) return 'duracionMultiplo';
    return 'duracionRango';
  }
  if (duracion % 5 !== 0) return 'duracionMultiplo';
  if (!/^\d{2}:\d{2}$/.test(f.inicio) || !/^\d{2}:\d{2}$/.test(f.fin)) return 'formato';
  if (!Number.isInteger(f.diaSemana) || f.diaSemana < 0 || f.diaSemana > 6) return 'formato';
  const i = aMinutos(f.inicio);
  const fi = aMinutos(f.fin);
  if (i % 5 !== 0 || fi % 5 !== 0) return 'horasMultiplo';
  if (fi <= i) return 'finPosterior';
  return null;
}

/** Inicios ("HH:MM") de los turnos completos de una franja. */
export function iniciosDeFranja(f: FranjaPlantilla, duracion: number): string[] {
  const r: string[] = [];
  for (let t = aMinutos(f.inicio); t + duracion <= aMinutos(f.fin); t += duracion) r.push(deMinutos(t));
  return r;
}

/** Cruce entre dos franjas del mismo día: devuelve el tramo común o null. Contiguas no se cruzan. */
export function cruce(a: FranjaPlantilla, b: FranjaPlantilla): { inicio: string; fin: string } | null {
  if (a.diaSemana !== b.diaSemana) return null;
  const ini = Math.max(aMinutos(a.inicio), aMinutos(b.inicio));
  const fin = Math.min(aMinutos(a.fin), aMinutos(b.fin));
  return ini < fin ? { inicio: deMinutos(ini), fin: deMinutos(fin) } : null;
}

export interface TurnoGenerado {
  inicio: Date;
  fin: Date;
}

/**
 * Genera los turnos de una plantilla entre `desde` (fecha de vigencia o hoy) y `hasta`
 * (último día del horizonte PAR-03, incluido completo), en la zona de la sede.
 */
export function generarTurnos(
  franjas: FranjaPlantilla[],
  duracion: number,
  desde: string,
  hasta: string,
  zona: string,
): TurnoGenerado[] {
  const r: TurnoGenerado[] = [];
  for (let f = desde; f <= hasta; f = sumarDias(f, 1)) {
    const ds = diaSemana(f);
    for (const fr of franjas.filter((x) => x.diaSemana === ds)) {
      for (const h of iniciosDeFranja(fr, duracion)) {
        const inicio = instanteSede(f, h, zona);
        r.push({ inicio, fin: new Date(inicio.getTime() + duracion * 60000) });
      }
    }
  }
  return r;
}
