-- Rol de la aplicación (sin UPDATE/DELETE sobre auditoría; los permisos los da la migración 001)
-- La contraseña es un valor de prueba del entorno local; en AWS viene de Secrets Manager.
CREATE ROLE medireserva_app LOGIN PASSWORD 'app';
GRANT CONNECT ON DATABASE medireserva TO medireserva_app;
GRANT USAGE ON SCHEMA public TO medireserva_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO medireserva_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO medireserva_app;
CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE EXTENSION IF NOT EXISTS btree_gist;
