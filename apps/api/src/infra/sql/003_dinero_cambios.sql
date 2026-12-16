-- MediReserva · incremento 3: convenios EPS, cobertura y copago, cancelación, reprogramación,
-- recordatorios y notificaciones con reintentos (HU-2.3, HU-5.3, HU-6.2, HU-6.3, HU-8.2, HU-8.3).

-- EPS y convenios (HU-2.3)
CREATE TABLE IF NOT EXISTS eps (
  id uuid PRIMARY KEY,
  nombre text NOT NULL UNIQUE,
  activa boolean NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS convenio_eps (
  id uuid PRIMARY KEY,
  eps_id uuid NOT NULL REFERENCES eps(id),
  especialidad_id uuid NOT NULL REFERENCES especialidad(id),
  sede_id uuid REFERENCES sede(id),             -- NULL: todas las sedes
  cubierta boolean NOT NULL DEFAULT true,
  tipo text NOT NULL CHECK (tipo IN ('porcentaje','fijo')),
  valor numeric(12,2) NOT NULL CHECK (valor >= 0),
  requiere_autorizacion boolean NOT NULL DEFAULT false,
  vigente_desde date NOT NULL,
  vigente_hasta date,
  creado_en timestamptz NOT NULL,
  CHECK (tipo = 'fijo' OR valor <= 100)
);
CREATE INDEX IF NOT EXISTS convenio_eps_busqueda ON convenio_eps (eps_id, especialidad_id);

ALTER TABLE usuario ADD COLUMN IF NOT EXISTS eps_id uuid REFERENCES eps(id);

-- Cobertura elegida en la retención: el copago se calcula una sola vez y queda congelado (AC-2.3-03)
ALTER TABLE retencion ADD COLUMN IF NOT EXISTS tarifa int;
ALTER TABLE retencion ADD COLUMN IF NOT EXISTS eps_id uuid REFERENCES eps(id);
ALTER TABLE retencion ADD COLUMN IF NOT EXISTS autorizacion text;
ALTER TABLE retencion ADD COLUMN IF NOT EXISTS eps_sin_respuesta int NOT NULL DEFAULT 0;
ALTER TABLE retencion ADD COLUMN IF NOT EXISTS eps_mensaje text;

ALTER TABLE cita ADD COLUMN IF NOT EXISTS eps_id uuid REFERENCES eps(id);
ALTER TABLE cita ADD COLUMN IF NOT EXISTS autorizacion text;
ALTER TABLE cita ADD COLUMN IF NOT EXISTS tarifa int;
ALTER TABLE cita ADD COLUMN IF NOT EXISTS cancelada_en timestamptz;
ALTER TABLE cita ADD COLUMN IF NOT EXISTS reprogramada_en timestamptz;

-- Anulación de autorizaciones EPS al cancelar (AC-6.2-09) y bandeja de conciliación EPS
CREATE TABLE IF NOT EXISTS anulacion_eps (
  id uuid PRIMARY KEY,
  cita_id uuid NOT NULL REFERENCES cita(id) UNIQUE,
  eps_id uuid NOT NULL REFERENCES eps(id),
  autorizacion text NOT NULL,
  estado text NOT NULL CHECK (estado IN ('pendiente','anulada','pendiente_gestion')),
  intentos int NOT NULL DEFAULT 0,
  creado_en timestamptz NOT NULL,
  resuelto_en timestamptz
);

-- Notificaciones: registro de cada envío con canal, plantilla, hora y resultado (HU-8.3)
ALTER TABLE notificacion ADD COLUMN IF NOT EXISTS evento_id uuid;
ALTER TABLE notificacion ADD COLUMN IF NOT EXISTS de_clinica boolean NOT NULL DEFAULT false;
ALTER TABLE notificacion ADD COLUMN IF NOT EXISTS destino text;
ALTER TABLE notificacion ADD COLUMN IF NOT EXISTS asunto text;
ALTER TABLE notificacion ADD COLUMN IF NOT EXISTS texto text;
ALTER TABLE notificacion ADD COLUMN IF NOT EXISTS ultimo_intento_en timestamptz;
ALTER TABLE notificacion ADD COLUMN IF NOT EXISTS envios jsonb NOT NULL DEFAULT '[]';

-- Alertas para recepción con la sede (llamar al paciente)
ALTER TABLE alerta ADD COLUMN IF NOT EXISTS sede_id uuid;

GRANT SELECT, INSERT, UPDATE, DELETE ON eps, convenio_eps, anulacion_eps TO medireserva_app;
