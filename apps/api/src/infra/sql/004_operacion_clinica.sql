-- Incremento 4 · Operación clínica: citas afectadas (HU-3.3), cambio de horario (HU-3.4) y asistencia (HU-7.1)

-- Cita afectada por la clínica y registro de asistencia
ALTER TABLE cita ADD COLUMN IF NOT EXISTS afectada_en timestamptz;
ALTER TABLE cita ADD COLUMN IF NOT EXISTS asistencia_en timestamptz;
ALTER TABLE cita ADD COLUMN IF NOT EXISTS asistencia_por uuid;

-- Retención cubierta por un bloqueo o cierre confirmado (S-73): no admite nuevos intentos de pago
ALTER TABLE retencion ADD COLUMN IF NOT EXISTS bloqueada_en timestamptz;

-- Plantilla anterior, vigente hasta el día anterior a la nueva vigencia (HU-3.4)
ALTER TABLE plantilla_horario ADD COLUMN IF NOT EXISTS anterior jsonb;

-- Reporte "Citas sin registrar" de las 00:30 por sede (HU-7.1, S-64)
CREATE TABLE IF NOT EXISTS reporte_sin_registrar (
  id uuid PRIMARY KEY,
  sede_id uuid NOT NULL REFERENCES sede(id),
  generado_en timestamptz NOT NULL,
  citas jsonb NOT NULL DEFAULT '[]',
  UNIQUE (sede_id, generado_en)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON reporte_sin_registrar TO medireserva_app;
