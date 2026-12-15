/**
 * Catálogo único de mensajes de MediReserva (RNF-017).
 * Fuente: sección 14 de la HU V6 (MSG-01 a MSG-30) y textos literales de los criterios Gherkin.
 * La UI y la API usan exactamente estos textos; las pruebas de contrato comparan literal.
 */

export const MSG = {
  'MSG-01': { texto: 'Tipo de documento no admitido', http: 400 },
  'MSG-02': { texto: 'Máximo 60 caracteres', http: 400 },
  'MSG-03': { texto: 'Resuelve el CAPTCHA', http: 400 },
  'MSG-04': { texto: 'Reenviar enlace', http: null },
  'MSG-05': { texto: 'Hola <primer nombre>', http: null },
  'MSG-06': { texto: 'No tienes permisos para crear administradores', http: 403 },
  'MSG-07': { texto: 'Hay <N> reservas en proceso de pago. Intenta de nuevo después de las <HH:MM:SS>', http: 409 },
  'MSG-08': { texto: 'Pedir otro código', http: null },
  'MSG-09': { texto: 'Selecciona una zona horaria válida', http: 400 },
  'MSG-10': { texto: 'La especialidad tiene <N> citas futuras', http: 409 },
  'MSG-11': { texto: 'El rango máximo permitido es /28 en IPv4 y /64 en IPv6', http: 400 },
  'MSG-12': { texto: 'Ingresa una IP válida', http: 400 },
  'MSG-13': { texto: 'La vigencia debe empezar a partir de mañana', http: 400 },
  'MSG-14': { texto: 'Configura la tarifa de <especialidad> en <sede> antes de publicar el horario', http: 409 },
  'MSG-15': { texto: 'Las horas deben ser múltiplos de 5 minutos', http: 400 },
  'MSG-16': { texto: 'Selecciona una especialidad', http: 400 },
  'MSG-17': { texto: 'Tu banco no confirmó el pago a tiempo. No se hizo ningún cobro. Puedes intentar de nuevo', http: null },
  'MSG-18': { texto: 'Tu banco rechazó el pago y el tiempo para confirmar terminó. El turno se liberó. No se hizo ningún cobro', http: null },
  'MSG-19': { texto: 'Copago: <monto> COP', http: null },
  'MSG-20': { texto: 'Pagar como particular (<tarifa> COP)', http: null },
  'MSG-21': { texto: 'Reembolsado <monto> COP', http: null },
  'MSG-22': { texto: 'Te devolveremos <monto> COP', http: null },
  'MSG-23': { texto: 'Indica el motivo de la corrección', http: 400 },
  'MSG-24': { texto: 'descartado: <motivo>', http: null },
  'MSG-25': { texto: '<N> enviadas, <M> fallidas', http: null },
  'MSG-26': { texto: 'Éxito|Denegado|Rechazado', http: null },
  'MSG-27': { texto: 'Exportación de auditoría', http: null },
  'MSG-28': { texto: 'Recibimos dos pagos para esta cita. Te devolveremos <monto> COP del pago duplicado', http: null },
  'MSG-29': { texto: 'La frecuencia de las consultas intermedias debe ser de 4, 6, 8 o 12 horas', http: 400 },
  'MSG-30': { texto: 'Ese ya es tu número', http: 400 },
} as const;

export type IdMensaje = keyof typeof MSG;

/** Sustituye los marcadores <x> de un texto del catálogo. */
export function msg(id: IdMensaje, valores: Record<string, string | number> = {}): string {
  let t: string = MSG[id].texto;
  for (const [k, v] of Object.entries(valores)) t = t.split(`<${k}>`).join(String(v));
  return t;
}

/** Resultados de auditoría (MSG-26). */
export const RESULTADO = { exito: 'Éxito', denegado: 'Denegado', rechazado: 'Rechazado' } as const;
export type Resultado = (typeof RESULTADO)[keyof typeof RESULTADO];

/** Textos literales de los criterios Gherkin de la HU V6 (normativos). */
export const T = {
  // HU-1.1
  revisaCorreo: 'Revisa tu correo para continuar',
  politicaObligatoria: 'Debes aceptar la política de tratamiento de datos para continuar',
  correoInvalido: 'Ingresa un correo válido',
  claveCorta: 'La contraseña debe tener al menos 10 caracteres',
  claveLetraNumero: 'La contraseña debe incluir al menos una letra y un número',
  claveComprometida: 'Esta contraseña es muy común o fue filtrada. Elige otra',
  menorEdad: 'Debes ser mayor de edad para registrarte',
  nombreCaracteres: 'El nombre solo admite letras, espacios, apóstrofo y guion',
  nombreSinLetra: 'El nombre debe contener al menos una letra',
  celularInvalido: 'Ingresa un celular colombiano de 10 dígitos que empiece por 3',
  demasiadosIntentos: 'Demasiados intentos. Espera un minuto',
  asuntoContinuaRegistro: 'Continúa tu registro',
  asuntoIntentoRegistro: 'Alguien intentó crear una cuenta con tus datos',
  registroNoCompletado:
    'No pudimos completar el registro con estos datos. Si ya tienes una cuenta, inicia sesión o recupera tu contraseña',
  enlaceVencido: 'El enlace venció',
  reenviarVerificacion: 'Reenviar verificación',
  pendienteVerificacion: 'Pendiente de verificación',
  verificaCelular: 'Verifica tu celular',
  crearCuenta: 'Crear cuenta',
  // HU-1.2
  credencialesIncorrectas: 'Correo o contraseña incorrectos',
  verificaCorreo: 'Verifica tu correo para activar la cuenta',
  sesionRequerida: 'Inicia sesión para continuar',
  mfaRequerida: 'Ingresa el código de tu aplicación de autenticación',
  mfaInvalida: 'El código de verificación no es válido',
  mfaConfigurar: 'Configura la verificación en dos pasos para continuar',
  asuntoAlertaFallos: 'Detectamos intentos fallidos de inicio de sesión en tu cuenta',
  misCitas: 'Mis citas',
  // HU-1.3
  recuperacionNeutra: 'Si el correo está registrado, recibirás un enlace en unos minutos',
  enlaceInvalido: 'El enlace no es válido o ya venció',
  claveActualizada: 'Tu contraseña se actualizó. Inicia sesión con tu nueva contraseña',
  asuntoRecuperacion: 'Restablece tu contraseña',
  reinicioPropio: 'El reinicio debe aprobarlo otro Administrador general',
  reinicioSinVerificacion: 'Registra la verificación de identidad antes de continuar',
  asuntoConfigurarMfa: 'Configura de nuevo tu verificación en dos pasos',
  // HU-1.4
  correoNecesario: 'Necesario para tus comprobantes',
  verificaCelularWhatsapp: 'Verifica tu celular para activar WhatsApp',
  numeroEnOtraCuenta: 'Este número ya recibe avisos de otra cuenta. Usa otro número para WhatsApp',
  // HU-1.5
  sinPermisosSede: (sede: string) => `No tienes permisos sobre ${sede}`,
  minimoAdmins: 'Debe haber al menos 2 Administradores generales activos',
  medicoConCitas: (n: number) =>
    `El médico tiene ${n} citas futuras. Bloquea su agenda primero para notificar a los pacientes`,
  reservasEnCurso: (n: number, hora: string) =>
    n === 1
      ? `Hay 1 reserva en proceso de pago. Intenta de nuevo después de las ${hora}`
      : `Hay ${n} reservas en proceso de pago. Intenta de nuevo después de las ${hora}`,
  asuntoInvitacion: 'Te invitamos a MediReserva',
  // HU-1.6
  cancelaCitasAntes: 'Cancela tus citas futuras antes de eliminar tu cuenta',
  // HU-1.7
  codigoVencido: 'El código venció',
  codigoInvalido: 'El código no es válido. Pide otro código',
  codigoIncorrecto: 'El código no es correcto',
  esperaReenvio: (s: number) => `Podrás pedir otro código en ${s} segundos`,
  maximoCodigos: 'Alcanzaste el máximo de códigos por hoy. Intenta mañana o acércate a una sede',
  codigoPorLlamada: 'Recibir el código por llamada',
  proveedorCaido:
    'No podemos enviarte el código en este momento. Tu cuenta quedó activa y podrás verificar tu celular más tarde',
  sinVerificar: 'sin verificar',
  // HU-2.1
  sedeConCitas: (n: number) => `La sede tiene ${n} citas futuras. Registra un cierre de sede primero`,
  // HU-2.5
  parametrosGuardados: 'Parámetros guardados',
  parametrosCambiaron: 'Los parámetros cambiaron. Recarga para ver los valores actuales',
  // HU-3.1
  horarioGuardado: 'Horario guardado',
  duracionRango: 'La duración debe estar entre 10 y 120 minutos',
  duracionMultiplo: 'La duración debe ser múltiplo de 5',
  finPosterior: 'La hora de fin debe ser posterior a la de inicio',
  agendaModificada: 'La agenda fue modificada por otra persona. Recarga para ver los cambios',
  // Transversales
  noAutorizado: 'No tienes permiso para realizar esta acción',
  metodoNoPermitido: 'Método no permitido',
  conflicto: 'La operación entra en conflicto con otra en curso. Intenta de nuevo',
  datoInvalido: 'Revisa los datos ingresados',
  errorInterno: 'Ocurrió un error inesperado. Intenta de nuevo',
} as const;

// ---------------- Formatos de presentación (S-96, sección 14.5) ----------------

/** 85000 -> "85.000 COP" */
export function formatoCOP(monto: number): string {
  const s = Math.round(monto)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${s} COP`;
}

/** "+573001234567" -> "+57 300 123 4567" */
export function formatoCelular(e164: string): string {
  const m = /^\+57(\d{3})(\d{3})(\d{4})$/.exec(e164);
  return m ? `+57 ${m[1]} ${m[2]} ${m[3]}` : e164;
}

/** "4242" -> "•••• 4242" */
export function formatoTarjeta(ultimos4: string): string {
  return `•••• ${ultimos4}`;
}

function partes(fecha: Date, zona: string) {
  const f = new Intl.DateTimeFormat('en-GB', {
    timeZone: zona,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(fecha);
  const g = (t: string) => f.find((p) => p.type === t)!.value;
  return { d: g('day'), m: g('month'), a: g('year'), h: g('hour'), mi: g('minute'), s: g('second') };
}

/** dd/mm/aaaa en la zona de la sede */
export function formatoFecha(fecha: Date, zona = 'America/Bogota'): string {
  const p = partes(fecha, zona);
  return `${p.d}/${p.m}/${p.a}`;
}

/** HH:mm (24 h) en la zona de la sede */
export function formatoHora(fecha: Date, zona = 'America/Bogota'): string {
  const p = partes(fecha, zona);
  return `${p.h}:${p.mi}`;
}

/** HH:MM:SS en la zona de la sede */
export function formatoHoraSegundos(fecha: Date, zona = 'America/Bogota'): string {
  const p = partes(fecha, zona);
  return `${p.h}:${p.mi}:${p.s}`;
}
