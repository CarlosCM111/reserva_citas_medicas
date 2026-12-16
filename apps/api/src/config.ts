/** Configuración por variables de entorno (sin secretos en el código; en AWS vienen de Secrets Manager). */
export const config = {
  modo: (process.env.MODO ?? 'prod') as 'qa' | 'prod' | 'dev',
  puerto: Number(process.env.PUERTO ?? 4000),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://medireserva_app:app@localhost:5432/medireserva',
  databaseUrlAdmin: process.env.DATABASE_URL_ADMIN ?? 'postgres://medireserva:medireserva@localhost:5432/medireserva',
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
  simuladoresUrl: process.env.SIMULADORES_URL ?? 'http://localhost:4100',
  smtpHost: process.env.SMTP_HOST ?? 'localhost',
  smtpPort: Number(process.env.SMTP_PORT ?? 1025),
  webUrl: process.env.WEB_URL ?? 'http://localhost:3000',
  /** Enlace opcional a la bandeja de correo que se ofrece tras confirmar (en local, Mailpit). Vacío = sin enlace. */
  bandejaCorreoUrl: process.env.BANDEJA_CORREO_URL ?? '',
  entorno: process.env.ENTORNO ?? 'qa',
  zonaPorDefecto: 'America/Bogota',
  versionPolitica: process.env.VERSION_POLITICA ?? '2026-12',
};

export const esQa = () => config.modo === 'qa';
