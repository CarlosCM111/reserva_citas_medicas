-- MediReserva · incremento 2: calendario, bloqueos, búsqueda, retención, pagos, conciliación, reembolsos,
-- citas y notificaciones. Valores congelados como columnas (sección 4.3 de la HU V6, plan 4.2).

-- Calendario (HU-2.4): cierres de sede de día completo o rango horario. Los festivos siguen en `festivo`.
CREATE TABLE IF NOT EXISTS cierre_sede (
  id uuid PRIMARY KEY,
  sede_id uuid NOT NULL REFERENCES sede(id),
  inicio timestamptz NOT NULL,
  fin timestamptz NOT NULL CHECK (fin > inicio),
  motivo text NOT NULL,
  autor uuid REFERENCES usuario(id),
  creado_en timestamptz NOT NULL,
  eliminado_en timestamptz
);

-- Bloqueos de agenda (HU-3.2): motivo interno de 1 a 200 caracteres, nunca visible para pacientes
CREATE TABLE IF NOT EXISTS bloqueo (
  id uuid PRIMARY KEY,
  medico_id uuid NOT NULL REFERENCES medico(id),
  sede_id uuid REFERENCES sede(id),
  inicio timestamptz NOT NULL,
  fin timestamptz NOT NULL CHECK (fin > inicio),
  motivo text NOT NULL CHECK (char_length(motivo) BETWEEN 1 AND 200),
  origen text NOT NULL DEFAULT 'bloqueo' CHECK (origen IN ('bloqueo','cierre','festivo')),
  autor uuid REFERENCES usuario(id),
  creado_en timestamptz NOT NULL,
  eliminado_en timestamptz,
  eliminado_por uuid
);
CREATE INDEX IF NOT EXISTS bloqueo_medico ON bloqueo (medico_id, inicio) WHERE eliminado_en IS NULL;

-- Suspensión por inasistencias (se crea aquí porque la retención la revalida; HU-7.2 la calcula en el incremento 5)
CREATE TABLE IF NOT EXISTS suspension (
  id uuid PRIMARY KEY,
  usuario_id uuid NOT NULL REFERENCES usuario(id),
  hasta date NOT NULL,              -- último día suspendido, incluido (S-83)
  motivo text NOT NULL,
  creado_en timestamptz NOT NULL,
  levantada_en timestamptz
);

-- Retención (HU-4.2): una activa por paciente (PAR-06) y una por turno
CREATE TABLE IF NOT EXISTS retencion (
  id uuid PRIMARY KEY,
  turno_id uuid NOT NULL REFERENCES turno(id),
  paciente_id uuid NOT NULL REFERENCES usuario(id),
  estado text NOT NULL DEFAULT 'activa' CHECK (estado IN ('activa','expirada','liberada','confirmada','verificacion')),
  creada_en timestamptz NOT NULL,
  vence_base timestamptz NOT NULL,   -- creada_en + PAR-01 congelado
  par01 int NOT NULL,                -- minutos
  par07 int NOT NULL,                -- segundos
  par09 int NOT NULL,                -- intentos
  par31 int NOT NULL,                -- minutos
  monto int NOT NULL,                -- tarifa congelada (S-07)
  cobertura text NOT NULL DEFAULT 'particular',
  intentos_fallidos int NOT NULL DEFAULT 0,
  mensaje text,                      -- último mensaje de negocio para la pantalla
  reprograma_cita_id uuid,
  terminada_en timestamptz,
  version int NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS retencion_activa_paciente ON retencion (paciente_id) WHERE estado = 'activa';
CREATE UNIQUE INDEX IF NOT EXISTS retencion_activa_turno ON retencion (turno_id) WHERE estado = 'activa';

-- Cita (estado según la sección 3.1). Se crea al confirmarse o al pasar el pago a verificación.
CREATE SEQUENCE IF NOT EXISTS cita_codigo_seq START 123;
CREATE TABLE IF NOT EXISTS cita (
  id uuid PRIMARY KEY,
  codigo text NOT NULL UNIQUE,
  turno_id uuid NOT NULL REFERENCES turno(id),
  paciente_id uuid NOT NULL REFERENCES usuario(id),
  retencion_id uuid REFERENCES retencion(id),
  estado text NOT NULL CHECK (estado IN ('Retenida','Pago en verificación','Confirmada','Reprogramación requerida','Cancelada por paciente','Cancelada por la clínica','Expirada','Atendida','No asistió')),
  monto int NOT NULL,
  cobertura text NOT NULL DEFAULT 'particular',
  -- Congelados al confirmar (S-95, S-104)
  par10 int, par11 int, par14 int, par15 int, par16 jsonb,
  reprogramaciones int NOT NULL DEFAULT 0,
  plazo_respuesta timestamptz,
  creada_en timestamptz NOT NULL,
  confirmada_en timestamptz,
  actualizada_en timestamptz NOT NULL,
  motivo_estado text
);
CREATE UNIQUE INDEX IF NOT EXISTS cita_activa_turno ON cita (turno_id) WHERE estado IN ('Confirmada','Atendida','No asistió');
CREATE INDEX IF NOT EXISTS cita_paciente ON cita (paciente_id, estado);

-- Pago (sección 3.2): ningún campo de PAN, fecha de vencimiento o CVV (RNF-007)
CREATE TABLE IF NOT EXISTS pago (
  id uuid PRIMARY KEY,
  retencion_id uuid REFERENCES retencion(id),
  cita_id uuid REFERENCES cita(id),
  paciente_id uuid NOT NULL REFERENCES usuario(id),
  turno_id uuid NOT NULL REFERENCES turno(id),
  sede_id uuid,
  medico_id uuid,
  especialidad_id uuid,
  referencia text NOT NULL UNIQUE,
  tx_id text UNIQUE,
  llave_idempotencia text NOT NULL UNIQUE,
  intento_n int NOT NULL,
  estado text NOT NULL,
  monto int NOT NULL,
  franquicia text,
  ultimos4 text,
  token text,
  enviado_en timestamptz NOT NULL,
  desafio_desde timestamptz,
  regreso_en timestamptz,
  verificacion_desde timestamptz,
  ventana_min int,                  -- PAR-08 (a) congelado al pasar a verificación o al anularse (S-101)
  anulado_en timestamptz,
  resuelto_en timestamptz,
  mensaje text,
  historial jsonb NOT NULL DEFAULT '[]',
  creado_en timestamptz NOT NULL,
  CHECK (ultimos4 IS NULL OR ultimos4 ~ '^\d{4}$')
);
CREATE INDEX IF NOT EXISTS pago_paciente ON pago (paciente_id, estado);
CREATE INDEX IF NOT EXISTS pago_verificacion ON pago (estado) WHERE estado = 'En verificación';

-- Webhooks recibidos (antirreplay por identificador de evento, CV-RF-011-06)
CREATE TABLE IF NOT EXISTS evento_pasarela (
  id_evento text PRIMARY KEY,
  firma_ok boolean NOT NULL,
  marca_tiempo timestamptz,
  payload_hash text NOT NULL,
  recibido_en timestamptz NOT NULL,
  resultado text NOT NULL
);

-- Reembolsos (HU-6.4): 0 dobles reembolsos por motivo
CREATE TABLE IF NOT EXISTS reembolso (
  id uuid PRIMARY KEY,
  pago_id uuid NOT NULL REFERENCES pago(id),
  motivo text NOT NULL,
  monto int NOT NULL CHECK (monto > 0),
  llave_idempotencia text NOT NULL UNIQUE,
  estado text NOT NULL CHECK (estado IN ('Reembolso pendiente','Reembolsado','Reembolso fallido')),
  intentos int NOT NULL DEFAULT 0,
  proxima_ejecucion timestamptz,
  fecha_maxima date NOT NULL,
  manual boolean NOT NULL DEFAULT false,
  soporte text,
  creado_en timestamptz NOT NULL,
  completado_en timestamptz,
  UNIQUE (pago_id, motivo)
);

-- Notificaciones: un solo comprobante por cita y canal
CREATE TABLE IF NOT EXISTS notificacion (
  id uuid PRIMARY KEY,
  cita_id uuid REFERENCES cita(id),
  usuario_id uuid REFERENCES usuario(id),
  canal text NOT NULL CHECK (canal IN ('correo','whatsapp')),
  plantilla text NOT NULL,
  programada_para timestamptz NOT NULL,
  enviada_en timestamptz,
  resultado text,
  intentos int NOT NULL DEFAULT 0,
  UNIQUE (cita_id, canal, plantilla, programada_para)
);

-- Reporte de conciliación (HU-5.5)
CREATE TABLE IF NOT EXISTS conciliacion (
  id bigserial PRIMARY KEY,
  fecha_reporte date NOT NULL,
  referencia text NOT NULL,
  tipo text NOT NULL,
  detalle jsonb NOT NULL DEFAULT '{}',
  creado_en timestamptz NOT NULL,
  UNIQUE (fecha_reporte, referencia, tipo)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON cierre_sede, bloqueo, suspension, retencion, cita, pago, evento_pasarela, reembolso, notificacion, conciliacion TO medireserva_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO medireserva_app;
