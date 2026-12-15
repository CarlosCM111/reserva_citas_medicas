/**
 * Máquinas de estado de la cita, el pago y el turno (sección 3 de la HU V6, plan 5.1).
 * Tabla explícita (origen, evento) -> destino. Un par no listado lanza TransicionProhibida (HTTP 409).
 */

export class TransicionProhibida extends Error {
  constructor(
    public readonly maquina: string,
    public readonly origen: string,
    public readonly evento: string,
  ) {
    super(`Transición prohibida en ${maquina}: ${origen} --${evento}-->`);
  }
}

type Tabla = Record<string, Record<string, string>>;

function maquina(nombre: string, tabla: Tabla) {
  return {
    nombre,
    tabla,
    transicionar(origen: string, evento: string): string {
      const destino = tabla[origen]?.[evento];
      if (!destino) throw new TransicionProhibida(nombre, origen, evento);
      return destino;
    },
    permitido(origen: string, evento: string): boolean {
      return !!tabla[origen]?.[evento];
    },
  };
}

export const EstadoTurno = { Libre: 'Libre', Retenido: 'Retenido', Ocupado: 'Ocupado', Bloqueado: 'Bloqueado' } as const;

export const TURNO = maquina('turno', {
  Libre: { retener: 'Retenido', bloquear: 'Bloqueado' },
  Retenido: { vencer: 'Libre', liberar: 'Libre', confirmar: 'Ocupado', bloquear: 'Bloqueado' },
  Ocupado: { cancelar: 'Libre', bloquear: 'Bloqueado', reprogramar: 'Libre' },
  Bloqueado: { desbloquear: 'Libre' },
});

export const EstadoCita = {
  Retenida: 'Retenida',
  PagoEnVerificacion: 'Pago en verificación',
  Confirmada: 'Confirmada',
  ReprogramacionRequerida: 'Reprogramación requerida',
  CanceladaPaciente: 'Cancelada por paciente',
  CanceladaClinica: 'Cancelada por la clínica',
  Expirada: 'Expirada',
  Atendida: 'Atendida',
  NoAsistio: 'No asistió',
} as const;

const C = EstadoCita;
export const CITA = maquina('cita', {
  [C.Retenida]: {
    pagoAprobado: C.Confirmada,
    copagoCero: C.Confirmada,
    pagoEnVerificacion: C.PagoEnVerificacion,
    vencer: C.Expirada,
    volver: C.Expirada,
    intentosAgotados: C.Expirada,
  },
  [C.PagoEnVerificacion]: { exitoTardio: C.Confirmada, sinConfirmacion: C.Expirada },
  [C.Confirmada]: {
    cancelarPaciente: C.CanceladaPaciente,
    cancelarClinica: C.CanceladaClinica,
    bloqueoConPlazo: C.ReprogramacionRequerida,
    reprogramar: C.Confirmada,
    marcarAtendida: C.Atendida,
    marcarNoAsistio: C.NoAsistio,
  },
  [C.ReprogramacionRequerida]: {
    elegirTurno: C.Confirmada,
    vencerPlazo: C.CanceladaClinica,
    cancelarPaciente: C.CanceladaClinica,
  },
  [C.Atendida]: { corregir: C.NoAsistio },
  [C.NoAsistio]: { corregir: C.Atendida },
});

export const EstadoPago = {
  NoAplica: 'No aplica',
  EnAutenticacion: 'En autenticación',
  Pendiente: 'Pendiente',
  Aprobado: 'Aprobado',
  Rechazado: 'Rechazado',
  Anulado: 'Anulado',
  EnVerificacion: 'En verificación',
  ReembolsoPendiente: 'Reembolso pendiente',
  Reembolsado: 'Reembolsado',
  ReembolsoFallido: 'Reembolso fallido',
} as const;

const P = EstadoPago;
export const PAGO = maquina('pago', {
  [P.Pendiente]: {
    autenticar: P.EnAutenticacion,
    aprobar: P.Aprobado,
    rechazar: P.Rechazado,
    timeout: P.EnVerificacion,
    anular: P.Anulado,
  },
  [P.EnAutenticacion]: { aprobar: P.Aprobado, rechazar: P.Rechazado, vencer: P.Anulado, timeout: P.EnVerificacion },
  [P.EnVerificacion]: { aprobar: P.Aprobado, rechazar: P.Rechazado, sinConfirmacion: P.Rechazado },
  [P.Aprobado]: { reembolsar: P.ReembolsoPendiente },
  [P.Anulado]: { aprobacionTardia: P.ReembolsoPendiente },
  [P.ReembolsoPendiente]: { reembolsoOk: P.Reembolsado, reembolsoAgotado: P.ReembolsoFallido },
  [P.ReembolsoFallido]: { reembolsoManual: P.Reembolsado },
});
