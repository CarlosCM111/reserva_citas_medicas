/**
 * Datos semilla del entorno de QA (sección 14.3 de la HU V6 y sección 3 del índice de la Fase 2).
 * Son valores de prueba del entorno local: no corresponden a personas ni cuentas reales.
 * Los secretos TOTP del personal están aquí para que las pruebas generen códigos válidos.
 */
export const RELOJ_INICIAL = { fecha: '2026-12-15', hora: '10:00:00', zona: 'America/Bogota' };

export const SEDES = [
  { clave: 'norte', nombre: 'Sede Norte', direccion: 'Calle 127 # 15-20', ciudad: 'Bogotá', zona: 'America/Bogota', ips: ['190.25.10.4/32'] },
  { clave: 'sur', nombre: 'Sede Sur', direccion: 'Carrera 30 # 1-50 Sur', ciudad: 'Bogotá', zona: 'America/Bogota', ips: [] },
  { clave: 'centro', nombre: 'Sede Centro', direccion: 'Calle 19 # 7-30', ciudad: 'Bogotá', zona: 'America/Bogota', ips: [] },
];

export const ESPECIALIDADES = ['Dermatología', 'Medicina general', 'Pediatría'];

export const TARIFAS = [
  { especialidad: 'Dermatología', sede: 'norte', valor: 85000, desde: '2026-01-01' },
  { especialidad: 'Dermatología', sede: 'norte', valor: 90000, desde: '2027-01-01' },
  { especialidad: 'Dermatología', sede: 'sur', valor: 90000, desde: '2026-01-01' },
  { especialidad: 'Medicina general', sede: 'norte', valor: 60000, desde: '2026-01-01' },
  { especialidad: 'Medicina general', sede: 'sur', valor: 60000, desde: '2026-01-01' },
  { especialidad: 'Pediatría', sede: 'norte', valor: 70000, desde: '2026-01-01' },
];

export const FESTIVOS = [
  { fecha: '2026-12-25', nombre: 'Navidad' },
  { fecha: '2027-01-01', nombre: 'Año Nuevo' },
];

export const MANTENIMIENTO = { fecha: '2026-12-20', inicio: '00:00:00', fin: '04:00:00' };

export interface PersonaSemilla {
  clave: string;
  correo: string;
  clave_acceso: string;
  nombres: string;
  apellidos: string;
  rol: 'paciente' | 'medico' | 'recepcionista' | 'admin_sede' | 'admin_general';
  sedes?: string[];
  mfa?: string;
  tipoDoc?: 'CC' | 'CE' | 'PA';
  documento?: string;
  nacimiento?: string;
  celular?: string;
  estadoCelular?: 'pendiente' | 'verificado' | 'sin_verificar';
  correoVerificado?: boolean;
  medico?: { nombre: string; combinaciones: { especialidad: string; sede: string }[] };
}

export const PERSONAS: PersonaSemilla[] = [
  { clave: 'laura', correo: 'laura@clinica.com', clave_acceso: 'Laura2026Seg', nombres: 'Laura', apellidos: 'Gómez', rol: 'admin_general', mfa: 'JBSWY3DPEHPK3PXA' },
  { clave: 'pedro', correo: 'pedro@clinica.com', clave_acceso: 'Pedro2026Seg', nombres: 'Pedro', apellidos: 'Ramírez', rol: 'admin_general', mfa: 'KRSXG5CTMVRXEZLU' },
  { clave: 'admNorte', correo: 'adm.norte@clinica.com', clave_acceso: 'Norte2026Seg', nombres: 'Camila', apellidos: 'Torres', rol: 'admin_sede', sedes: ['norte'], mfa: 'MFRGGZDFMZTWQ2LK' },
  { clave: 'recNorte', correo: 'rec.norte@clinica.com', clave_acceso: 'Recep2026Seg', nombres: 'Diana', apellidos: 'López', rol: 'recepcionista', sedes: ['norte'], mfa: 'GEZDGNBVGY3TQOJQ' },
  {
    clave: 'nunez',
    correo: 'dr.nunez@clinica.com',
    clave_acceso: 'Nunez2026Seg',
    nombres: 'Andrés',
    apellidos: 'Núñez',
    rol: 'medico',
    sedes: ['norte', 'sur'],
    mfa: 'NBSWY3DPO5XXE3DE',
    medico: {
      nombre: 'Dr. Andrés Núñez',
      combinaciones: [
        { especialidad: 'Dermatología', sede: 'norte' },
        { especialidad: 'Dermatología', sede: 'sur' },
        { especialidad: 'Medicina general', sede: 'norte' },
      ],
    },
  },
  {
    clave: 'ortiz',
    correo: 'dra.ortiz@clinica.com',
    clave_acceso: 'Ortiz2026Seg',
    nombres: 'Patricia',
    apellidos: 'Ortiz',
    rol: 'medico',
    sedes: ['norte'],
    mfa: 'ORSXG5DJN5XGOZLT',
    medico: { nombre: 'Dra. Patricia Ortiz', combinaciones: [{ especialidad: 'Dermatología', sede: 'norte' }] },
  },
  {
    clave: 'ana',
    correo: 'ana@correo.com',
    clave_acceso: 'Medi2026Seg',
    nombres: 'Ana',
    apellidos: 'Pérez',
    rol: 'paciente',
    tipoDoc: 'CC',
    documento: '1020304050',
    nacimiento: '1990-05-10',
    celular: '+573001234567',
    estadoCelular: 'verificado',
    correoVerificado: true,
  },
  {
    clave: 'luis',
    correo: 'luis@correo.com',
    clave_acceso: 'Luis2026Seg',
    nombres: 'Luis',
    apellidos: 'Martínez',
    rol: 'paciente',
    tipoDoc: 'CC',
    documento: '80123456',
    nacimiento: '1985-03-20',
    celular: '+573101112233',
    estadoCelular: 'verificado',
    correoVerificado: true,
  },
  {
    clave: 'marta',
    correo: 'marta@correo.com',
    clave_acceso: 'Marta2026Seg',
    nombres: 'Marta',
    apellidos: 'Suárez',
    rol: 'paciente',
    tipoDoc: 'CC',
    documento: '39123456',
    nacimiento: '1979-07-01',
    celular: '+573001234576',
    estadoCelular: 'pendiente',
    correoVerificado: true,
  },
  {
    clave: 'rosa',
    correo: 'rosa@correo.com',
    clave_acceso: 'Rosa2026Seg',
    nombres: 'Rosa',
    apellidos: 'Méndez',
    rol: 'paciente',
    tipoDoc: 'CC',
    documento: '41987654',
    nacimiento: '1970-01-15',
    celular: '+573105550001',
    estadoCelular: 'sin_verificar',
    correoVerificado: true,
  },
];

/** Médicos sin cuenta de usuario (agenda, búsqueda, orden por nombre). */
export const MEDICOS_SIN_CUENTA = [
  { nombre: 'Dra. Lucía Peña', combinaciones: [{ especialidad: 'Dermatología', sede: 'norte' }] },
  { nombre: 'Dr. Álvarez', combinaciones: [{ especialidad: 'Dermatología', sede: 'sur' }] },
  { nombre: 'Dra. Úsuga', combinaciones: [{ especialidad: 'Dermatología', sede: 'norte' }] },
  { nombre: "Mary O'Connor", combinaciones: [{ especialidad: 'Pediatría', sede: 'norte' }] },
];

/** Lista simulada de contraseñas comprometidas (puerto de k-anonimato). */
export const CLAVES_COMPROMETIDAS = ['Password1234', 'Contrasena123', 'Qwerty123456', 'Colombia2026'];

/** EPS y convenios (HU-2.3, HU-5.3). Ana está afiliada a EPS Andina y Luis a Salud Total. */
export const EPS_SEMILLA: {
  nombre: string;
  afiliados: string[];
  convenios: { especialidad: string; cubierta: boolean; tipo: 'porcentaje' | 'fijo'; valor: number; autorizacion: boolean }[];
}[] = [
  {
    nombre: 'EPS Andina',
    afiliados: ['ana@correo.com'],
    convenios: [
      { especialidad: 'Dermatología', cubierta: true, tipo: 'porcentaje', valor: 17.5, autorizacion: false },
      { especialidad: 'Pediatría', cubierta: true, tipo: 'fijo', valor: 4500, autorizacion: false },
    ],
  },
  {
    nombre: 'Salud Total',
    afiliados: ['luis@correo.com'],
    convenios: [
      { especialidad: 'Dermatología', cubierta: false, tipo: 'porcentaje', valor: 0, autorizacion: false },
      { especialidad: 'Medicina general', cubierta: true, tipo: 'porcentaje', valor: 10, autorizacion: false },
    ],
  },
];
