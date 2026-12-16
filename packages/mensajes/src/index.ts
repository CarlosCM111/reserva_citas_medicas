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
  // HU-2.2
  tarifaMayorCero: 'La tarifa debe ser mayor que 0',
  tarifaEntera: 'La tarifa debe ser un valor entero en pesos',
  tarifaGuardada: 'Tarifa guardada',
  // HU-2.4
  festivoCerrado: (fecha: string) => `${fecha}: sede cerrada por festivo`,
  cierreAfecta: (n: number) =>
    `Este cierre afecta ${n} citas o reservas en curso. Podrás registrarlo cuando esté disponible la gestión de citas afectadas`,
  cierreGuardado: 'Cierre guardado',
  festivoGuardado: 'Festivo guardado',
  // HU-3.2
  bloqueoAfecta: (n: number) =>
    `Este bloqueo afecta ${n} citas o reservas en curso. Podrás registrarlo cuando esté disponible la gestión de citas afectadas`,
  motivoObligatorio: 'El motivo es obligatorio',
  motivoLargo: 'El motivo admite máximo 200 caracteres',
  bloqueoGuardado: 'Bloqueo guardado',
  bloqueoEliminado: 'Bloqueo eliminado',
  horarioNoDisponibleSinCobro: 'Este horario ya no está disponible. No se hizo ningún cobro',
  turnoNoDisponible: 'Ese turno ya no está disponible',
  clinicaCanceloPagando: 'La clínica canceló este horario mientras pagabas. Te devolveremos el 100 %',
  // HU-3.5
  agendaDeHoy: 'Agenda de hoy',
  // HU-4.1
  horaBogota: 'Hora de Bogotá',
  disponible: 'Disponible',
  noDisponible: 'No disponible',
  fechaFinalPosterior: 'La fecha final debe ser igual o posterior a la inicial',
  rangoMaximo: 'El rango máximo es de 31 días',
  fechasDesdeHoy: 'Selecciona fechas desde hoy',
  recorteHorizonte: (fecha: string) => `Mostramos turnos hasta el ${fecha}, el último día reservable`,
  soloHasta: (fecha: string) => `Solo puedes reservar hasta el ${fecha}`,
  minimoCaracteres: 'Escribe al menos 3 caracteres',
  proximoDisponible: (fecha: string, hora: string) => `No hay turnos en estas fechas. El próximo disponible es el ${fecha} a las ${hora}`,
  sinTurnosHorizonte: (esp: string, dias: number) =>
    `No hay turnos disponibles de ${esp} en los próximos ${dias} días. Prueba otra sede o vuelve a consultar más tarde`,
  errorBusqueda: 'No pudimos cargar los turnos. Inténtalo de nuevo',
  reintentar: 'Reintentar',
  muchasBusquedas: 'Hiciste muchas búsquedas seguidas. Espera un momento',
  resultadosActualizados: 'Los resultados se actualizaron',
  // HU-4.2
  turnoTomado: 'Este turno acaba de ser tomado',
  turnoTomadoReprogramar: 'Ese turno acaba de ser tomado',
  maximoCitas: (n: number) => `Alcanzaste el máximo de ${n} citas activas`,
  citaMismaHora: 'Ya tienes una cita a esa hora',
  citaMismaEspecialidad: (esp: string) => `Ya tienes una cita de ${esp} ese día`,
  suspendida: (fecha: string) => `Tu reserva en línea está suspendida hasta el ${fecha}`,
  muyPronto: 'Este turno empieza muy pronto para reservarlo en línea',
  retencionVencida: 'Tu tiempo para confirmar terminó. El turno se liberó',
  pagoEnVerificacionBloquea: (min: number) =>
    `Tenemos un pago tuyo en verificación. Podrás reservar de nuevo cuando lo resolvamos (máximo ${min} minutos)`,
  pagoEnCurso: 'Tienes un pago en curso. Espera su resultado',
  reservaNoActiva: (hora: string) => `Esta reserva ya no está activa. Continúa con tu turno de las ${hora}`,
  reservaNoActivaSinOtra: 'Esta reserva ya no está activa',
  procesandoPago: 'Estamos procesando tu pago',
  // HU-5.1
  cancelacionGratuita: (fecha: string, hora: string) => `Cancelación gratuita hasta el ${fecha} a las ${hora}`,
  cancelacionGratuitaVencida: (fecha: string, hora: string, devolucion: number) =>
    `Sin cancelación gratuita: el plazo terminó el ${fecha} a las ${hora}. Si cancelas, ${devolucion > 0 ? `se devuelve el ${devolucion} % de lo pagado` : 'no hay reembolso'}`,
  avisoTresDS: (min: number) => `Tu banco puede pedirte una confirmación. Tendrás hasta ${min} minutos para hacerla`,
  pagoNoDisponible: (hora: string) => `El pago no está disponible por ahora. Tu turno sigue apartado hasta las ${hora}`,
  pagoParticular: 'Pago particular',
  usarEps: 'Usar mi EPS',
  // HU-5.2
  tiempoTerminado: 'Tu tiempo para confirmar terminó',
  bancoRechazo: 'Tu banco rechazó el pago. Puedes intentar con otra tarjeta',
  pagoFallidoLiberado: 'No pudimos procesar tu pago. El turno se liberó',
  bancoNoConfirmo: 'Tu banco no confirmó el pago a tiempo. No se hizo ningún cobro',
  citaConfirmada: 'Tu cita quedó confirmada',
  detalleEnviado: (correo: string) => `Te enviamos el detalle de la cita a ${correo}`,
  abrirCorreo: 'Abrir mi correo',
  // HU-5.4
  sinRespuestaBanco: (min: number) =>
    `No recibimos respuesta del banco. Si se realizó un cobro, te confirmaremos la cita o te devolveremos el dinero automáticamente. Mientras lo verificamos no podrás reservar otro turno (máximo ${min} minutos)`,
  asuntoPagoVerificacion: 'Estamos verificando tu pago',
  /** AC-8.3-05: intento de pago rechazado porque la clínica bloqueó el horario (sin cobro). */
  asuntoPagoNoRealizado: 'Tu pago no se realizó',
  // HU-5.5
  tardioOcupado: (m: string) => `Tu pago llegó cuando el turno ya estaba ocupado. Te devolveremos ${m}`,
  tardioRetenido: (m: string) => `Tu pago llegó cuando el turno ya estaba apartado por otra persona. Te devolveremos ${m}`,
  tardioBloqueado: (m: string) => `El turno ya no está disponible. Te devolveremos ${m}`,
  tardioMaximo: (n: number, m: string) => `Alcanzaste el máximo de ${n} citas activas. Te devolveremos ${m}`,
  tardioMismaHora: (m: string) => `Ya tienes una cita a esa hora. Te devolveremos ${m}`,
  tardioMismaEspecialidad: (esp: string, m: string) => `Ya tienes una cita de ${esp} ese día. Te devolveremos ${m}`,
  tardioSuspendida: (m: string) => `Tu reserva en línea está suspendida. Te devolveremos ${m}`,
  tardioMuyCerca: (m: string) => `Tu pago llegó muy cerca de la hora de la cita. Te devolveremos ${m}`,
  tardioFueraVentana: (m: string) => `Recibimos tu pago tarde y no pudimos mantener el turno. Te devolveremos ${m}`,
  asuntoDevolucion: 'Devolución de tu pago',
  buscarOtroTurno: 'Buscar otro turno',
  // HU-6.1
  sinCitas: 'Aún no tienes citas',
  buscarCita: 'Buscar una cita',
  proximas: 'Próximas',
  historial: 'Historial',
  accionRequerida: 'Acción requerida',
  pagoDevuelto: 'Pago devuelto',
  devolucionEnCurso: 'Devolución en curso',
  devuelto: 'Devuelto',
  teContactaremos: 'Te contactaremos',
  verificandoPago: 'Verificando pago: si se realizó un cobro, te lo devolveremos',
  pagoEnVerificacion: 'Pago en verificación',
  devolucionEnCursoDetalle: (m: string, u4: string) => `Devolución en curso: ${m} a tu tarjeta terminada en ${u4}`,
  accionCancelarSinCosto: 'Cancelar sin costo',
  accionReprogramar: 'Reprogramar',
  accionCancelarSinReembolso: 'Cancelar (sin reembolso)',
  accionCancelar: 'Cancelar',
  accionElegirTurno: 'Elegir nuevo turno',
  accionCancelarRecibir: 'Cancelar y recibir mi dinero',
  // HU-6.4
  devolvimos: (m: string, u4: string, dias: number) =>
    `Te devolvimos ${m} a tu tarjeta terminada en ${u4}. Puede tardar hasta ${dias} días hábiles en verse en tu extracto`,
  devolucionFallida: 'No pudimos devolver el dinero a tu tarjeta. Te contactaremos en 2 días hábiles',
  procesandoDevolucion: (m: string) => `Estamos procesando la devolución de ${m}. Te avisaremos cuando se complete`,
  devolucionFechaMaxima: (m: string, fecha: string) => `Te devolveremos ${m} a más tardar el ${fecha}`,
  reembolsoManual: 'Manual',
  // HU-2.3 y HU-5.3
  porcentajeFuera: 'El porcentaje debe estar entre 0 y 100',
  fijoInvalido: 'El copago fijo debe ser un valor entero mayor o igual a 0',
  epsNoCubreMediReserva: 'Tu EPS no cubre esta especialidad en MediReserva',
  validaremosAfiliacion: (doc: string) => `Validaremos tu afiliación con ${doc}`,
  pagarCopago: 'Pagar copago',
  pagarComoParticular: (tarifa: string) => `Pagar como particular: ${tarifa}`,
  epsInactiva: 'Tu EPS reporta la afiliación como inactiva',
  epsNoCubre: 'Tu EPS no cubre esta especialidad',
  epsNoResponde: 'Tu EPS no responde en este momento',
  epsSinRespuestaReintentar: 'Tu EPS no respondió a tiempo. Puedes reintentar una vez o pagar como particular',
  autorizacionInvalida: 'La autorización no es válida o venció',
  ingresaAutorizacion: 'Tu EPS exige una autorización para esta especialidad. Ingresa el número de autorización',
  confirmarCita: 'Confirmar cita',
  pagoNoAplica: 'No aplica',
  // HU-6.2
  devolveremos: (m: string) => `Te devolveremos ${m}`,
  citaYaAtendida: 'Esta cita ya fue atendida',
  citaYaCancelada: 'Esta cita ya fue cancelada',
  citaYaEmpezo: 'La cita ya empezó y no se puede cancelar',
  plazoTermino: (hora: string) => `El plazo de cancelación gratuita terminó a las ${hora}. Si cancelas ahora no hay reembolso. ¿Deseas cancelar igual?`,
  citaCancelada: 'Tu cita fue cancelada',
  asuntoCancelacion: 'Tu cita fue cancelada',
  anulacionEpsPendiente: (cod: string) => `Anulación de autorización EPS pendiente de gestión: cita ${cod}`,
  // HU-6.3
  yaReprogramada: 'Esta cita ya fue reprogramada. Puedes cancelarla y reservar otra',
  reprogramarAntelacion: (h: number) => `Solo puedes reprogramar con ${h} horas de antelación`,
  reprogramarMismaSede: 'Solo puedes reprogramar en la misma sede. Para otra sede, cancela y reserva',
  reprogramarMismaEspecialidad: 'Solo puedes reprogramar en la misma especialidad',
  reprogramarSinAntelacion: (h: number) => `Ya no tienes ${h} horas de antelación. Tu cita original se mantiene`,
  reprogramarPagoVerificacion: (min: number) => `Tenemos un pago tuyo en verificación. Podrás reprogramar cuando lo resolvamos (máximo ${min} minutos)`,
  autorizacionNoCubreFecha: 'Tu autorización no cubre la nueva fecha. Puedes cancelar y reservar de nuevo',
  coberturaNoValidada: 'No pudimos validar tu cobertura. Tu cita original se mantiene',
  reprogramada: 'Reprogramada',
  citaReprogramada: 'Tu cita fue reprogramada',
  asuntoReprogramacion: 'Tu cita cambió de fecha',
  confirmarCambio: 'Confirmar cambio',
  // HU-8.2 y HU-8.3
  asuntoRecordatorio: 'Recordatorio de tu cita',
  descartadoCancelada: 'descartado: cita cancelada',
  descartadoInicio: 'descartado: la cita ya empieza',
  llamarPaciente: (nombre: string, cita: string) => `Contactar a ${nombre} por teléfono: cita ${cita} afectada`,
  // HU-8.1
  asuntoComprobante: 'Tu cita está confirmada',
  // HU-3.3 Citas afectadas por la clínica
  impactoAfecta: (origen: 'bloqueo' | 'cierre' | 'festivo', n: number) =>
    `Este ${origen} afecta ${n} ${n === 1 ? 'cita confirmada' : 'citas confirmadas'}. Los pacientes serán notificados`,
  impactoInmediatas: (n: number, umbral: string) =>
    n === 1
      ? `1 cita empieza en menos de ${umbral} y se cancelará de inmediato con devolución total`
      : `${n} citas empiezan en menos de ${umbral} y se cancelarán de inmediato con devolución total`,
  impactoIniciadas: (n: number) =>
    n === 1
      ? '1 cita ya iniciada no se modifica. Registra su asistencia o cancélala por la clínica'
      : `${n} citas ya iniciadas no se modifican. Registra su asistencia o cancélalas por la clínica`,
  impactoRetenidas: (n: number) =>
    n === 1
      ? '1 reserva en curso no podrá pagarse; si el pago ya estaba en curso, la cita se gestionará como afectada'
      : `${n} reservas en curso no podrán pagarse; si el pago ya estaba en curso, la cita se gestionará como afectada`,
  confirmaImpacto: 'Revisa el impacto y confirma para guardar',
  asuntoAfectada: 'Tu cita necesita un nuevo horario',
  citaAfectada: (cuando: string, plazo: string) =>
    `Tu cita del ${cuando} fue afectada por un cambio de la clínica. Elige un nuevo turno o cancélala y te devolvemos el 100 %. Tienes hasta el ${plazo}`,
  asuntoCanceladaClinica: 'La clínica canceló tu cita',
  canceladaPorClinica: (cuando: string, conReembolso: boolean) =>
    `La clínica canceló tu cita del ${cuando}.${conReembolso ? ' Te devolveremos el 100 %' : ''}`,
  canceladaMientrasPagabas: 'La clínica canceló este horario mientras pagabas. Te devolveremos el 100 %',
  plazoEleccionTermino: 'El plazo para elegir terminó. Tu cita fue cancelada y te devolveremos el 100 %',
  afectadaSiCancelas: (m: string) => `Tu cita fue afectada por la clínica. Si cancelas te devolvemos ${m}`,
  llamarCancelada: (nombre: string, cuando: string) => `Llamar a ${nombre}: cita ${cuando} cancelada por la clínica`,
  /** AC-8.3-04 (HU V7): "Llamar a Ana: cita 16/12/2026 09:00 afectada, responder antes de las 07:00"; si el plazo vence otro día, se nombra el día. */
  llamarAfectada: (nombre: string, cuando: string, plazo: string) => `Llamar a ${nombre}: cita ${cuando} afectada, responder antes ${plazo}`,
  alertaAdminAfectadas: (n: number, origen: string) => `${n} ${n === 1 ? 'cita afectada' : 'citas afectadas'} por ${origen}`,
  coberturaAsumida: 'EPS (diferencia asumida por la clínica)',
  nuevoTurnoConfirmado: 'Tu cita quedó confirmada en el nuevo turno, con el mismo pago',
  eligeTurnoAfectada: 'Elige el nuevo turno para tu cita (misma especialidad, cualquier sede)',
  // HU-3.4
  fueraDeHorario: (citas: string[]) =>
    citas.length === 1 ? `1 cita queda fuera del nuevo horario: ${citas[0]}` : `${citas.length} citas quedan fuera del nuevo horario: ${citas.join(', ')}`,
  decideFueraDeHorario: 'Elige "Mantener como excepción" o "Bloquear y notificar al paciente"',
  motivoCambioHorario: 'Cambio de horario',
  // HU-7.1
  citaNoComienza: 'La cita aún no ha comenzado',
  plazoAsistenciaVencido: 'Plazo vencido. Solicítalo al administrador',
  motivoCorreccion: 'Indica el motivo de la corrección',
  asistenciaRegistrada: 'Asistencia registrada',
  asistenciaCitaNoActiva: 'Solo se registra la asistencia de citas confirmadas',
  cancelarClinicaPlazo: 'El plazo para cancelar por la clínica terminó',
  cancelarClinicaAsistencia: 'Solo se pueden cancelar citas sin asistencia registrada',
  // HU-1.6 Derechos del titular
  pagoVerificacionSupresion: 'Tienes un pago en verificación. Podrás eliminar tu cuenta cuando se resuelva',
  devolucionEnCursoSupresion: (m: string) => `Tienes una devolución en curso de ${m}. Podrás eliminar tu cuenta cuando termine`,
  devolucionFallidaSupresion: 'Tienes una devolución pendiente de gestión. Te contactaremos antes de eliminar tu cuenta',
  copiaSolicitada: (fecha: string) => `Recibirás en tu correo un enlace a tus datos en PDF y JSON a más tardar el ${fecha}`,
  asuntoCopiaDatos: 'Copia de tus datos personales',
  copiaLista: 'Tus datos personales están listos. Descárgalos en PDF y JSON desde Mi cuenta:',
  cuentaEliminada: 'Tu cuenta fue eliminada y tus datos personales fueron anonimizados. Los registros de pagos y auditoría se conservan bloqueados por obligación legal',
  asuntoCuentaEliminada: 'Tu cuenta fue eliminada',
  // HU-7.2 Política de inasistencias
  asuntoSuspension: 'Tu reserva en línea fue suspendida',
  suspensionAviso: (fecha: string) =>
    `Por inasistencias repetidas, tu reserva en línea está suspendida hasta el ${fecha}. Tus citas confirmadas se mantienen`,
  suspensionExtendida: (fecha: string) => `Por una nueva inasistencia, tu reserva en línea está suspendida hasta el ${fecha}`,
  suspensionLevantada: 'Ya puedes volver a reservar en línea',
  suspendidaHasta: (fecha: string) => `Suspendida hasta el ${fecha}`,
  sinSuspension: 'El paciente no tiene una suspensión activa',
  // HU-9.2 Consulta y exportación de auditoría
  rangoAuditoria: 'El rango máximo es de 90 días',
  notaCsv:
    'Nota: toda celda de texto cuyo primer carácter distinto de espacio sea =, +, -, @, tabulación, retorno de carro o salto de línea lleva un apóstrofo inicial para que la hoja de cálculo la trate como texto. Las columnas numéricas se exportan como números.',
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
