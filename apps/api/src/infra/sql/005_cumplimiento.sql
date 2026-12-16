-- Incremento 5 · Cumplimiento: derechos ARCO (HU-1.6), política de inasistencias (HU-7.2) y exportación de auditoría (HU-9.2)

-- Solicitudes del titular: copia de datos (10 días hábiles, S-51) y supresión
CREATE TABLE IF NOT EXISTS solicitud_arco (
  id uuid PRIMARY KEY,
  usuario_id uuid NOT NULL REFERENCES usuario(id),
  tipo text NOT NULL CHECK (tipo IN ('copia','supresion')),
  creada_en timestamptz NOT NULL,
  fecha_limite date,
  entregada_en timestamptz,
  datos jsonb
);

-- Supresión: la cuenta queda desactivada y anonimizada; pagos y auditoría se conservan bloqueados (Ley 1581)
ALTER TABLE usuario ADD COLUMN IF NOT EXISTS suprimido_en timestamptz;
ALTER TABLE pago ADD COLUMN IF NOT EXISTS bloqueado_legal boolean NOT NULL DEFAULT false;

-- Suspensión por inasistencias: origen y levantamiento (S-83, H-V3-21)
ALTER TABLE suspension ADD COLUMN IF NOT EXISTS levantada_por uuid;
ALTER TABLE suspension ADD COLUMN IF NOT EXISTS motivo_levantamiento text;

GRANT SELECT, INSERT, UPDATE, DELETE ON solicitud_arco TO medireserva_app;

