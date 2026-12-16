-- HU-9.2: orden de inserción para desempatar eventos con la misma marca de tiempo
ALTER TABLE auditoria ADD COLUMN IF NOT EXISTS orden bigserial;
GRANT USAGE, SELECT ON SEQUENCE auditoria_orden_seq TO medireserva_app;
