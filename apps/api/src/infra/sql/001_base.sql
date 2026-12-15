-- MediReserva · esquema base (incremento 0 y 1)
-- Se ejecuta con el rol propietario. La API corre con medireserva_app (sin UPDATE/DELETE sobre auditoría).

CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- Intercalación española ICU para el orden de nombres (CV-RF-001-06)
DO $$ BEGIN
  CREATE COLLATION IF NOT EXISTS es_icu (provider = icu, locale = 'es-CO');
EXCEPTION WHEN others THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS migracion (nombre text PRIMARY KEY, aplicada_en timestamptz NOT NULL DEFAULT now());

-- Reloj simulado (solo lo usa el módulo QA; en producción la tabla queda vacía y no se lee)
CREATE TABLE IF NOT EXISTS reloj_qa (
  id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  base_simulada timestamptz NOT NULL,
  base_real timestamptz NOT NULL,
  congelado boolean NOT NULL DEFAULT true
);

-- Banderas de funcionalidad (D-14)
CREATE TABLE IF NOT EXISTS bandera_funcionalidad (
  nombre text PRIMARY KEY,
  activa boolean NOT NULL,
  entorno text NOT NULL,
  cambiado_por uuid,
  cambiado_en timestamptz
);

-- Parámetros versionados (HU-2.5, S-72)
CREATE TABLE IF NOT EXISTS parametro_conjunto (
  version int PRIMARY KEY,
  valores jsonb NOT NULL,
  autor uuid,
  creado_en timestamptz NOT NULL
);

-- Catálogo
CREATE TABLE IF NOT EXISTS sede (
  id uuid PRIMARY KEY,
  nombre text NOT NULL UNIQUE,
  direccion text NOT NULL,
  ciudad text NOT NULL,
  zona_iana text NOT NULL,
  activa boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS sede_ip (
  id uuid PRIMARY KEY,
  sede_id uuid NOT NULL REFERENCES sede(id),
  cidr inet NOT NULL,
  creado_por uuid,
  creado_en timestamptz NOT NULL,
  CHECK ((family(cidr) = 4 AND masklen(cidr) >= 28) OR (family(cidr) = 6 AND masklen(cidr) >= 64)),
  UNIQUE (sede_id, cidr)
);
CREATE TABLE IF NOT EXISTS especialidad (
  id uuid PRIMARY KEY,
  nombre text NOT NULL UNIQUE,
  activa boolean NOT NULL DEFAULT true
);

-- Identidad
CREATE TABLE IF NOT EXISTS usuario (
  id uuid PRIMARY KEY,
  tipo_doc text CHECK (tipo_doc IN ('CC','CE','PA')),
  documento_canonico text,
  documento_original text,
  nombres text NOT NULL,
  apellidos text NOT NULL,
  nacimiento date,
  correo text NOT NULL,
  correo_verificado boolean NOT NULL DEFAULT false,
  celular_e164 text,
  estado_celular text NOT NULL DEFAULT 'pendiente' CHECK (estado_celular IN ('pendiente','verificado','sin_verificar')),
  hash_clave text,
  rol text NOT NULL CHECK (rol IN ('paciente','medico','recepcionista','admin_sede','admin_general')),
  mfa_secreto text,
  mfa_activa boolean NOT NULL DEFAULT false,
  activo boolean NOT NULL DEFAULT true,
  anonimizado boolean NOT NULL DEFAULT false,
  whatsapp_activo boolean NOT NULL DEFAULT false,
  creado_en timestamptz NOT NULL,
  UNIQUE (tipo_doc, documento_canonico),
  UNIQUE (correo)
);
-- Opt-in de WhatsApp único por número verificado (S-90)
CREATE UNIQUE INDEX IF NOT EXISTS usuario_whatsapp_unico ON usuario (celular_e164) WHERE whatsapp_activo;

CREATE TABLE IF NOT EXISTS asignacion_sede (
  usuario_id uuid NOT NULL REFERENCES usuario(id),
  sede_id uuid NOT NULL REFERENCES sede(id),
  PRIMARY KEY (usuario_id, sede_id)
);

CREATE TABLE IF NOT EXISTS medico (
  id uuid PRIMARY KEY,
  usuario_id uuid UNIQUE REFERENCES usuario(id),
  nombre text NOT NULL,
  activo boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS medico_especialidad_sede (
  medico_id uuid NOT NULL REFERENCES medico(id),
  especialidad_id uuid NOT NULL REFERENCES especialidad(id),
  sede_id uuid NOT NULL REFERENCES sede(id),
  PRIMARY KEY (medico_id, especialidad_id, sede_id)
);

CREATE TABLE IF NOT EXISTS sesion (
  id uuid PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  usuario_id uuid NOT NULL REFERENCES usuario(id),
  creada_en timestamptz NOT NULL,
  ultimo_uso timestamptz NOT NULL,
  mfa_ok boolean NOT NULL DEFAULT false,
  revocada_en timestamptz,
  ip text
);
CREATE INDEX IF NOT EXISTS sesion_usuario ON sesion (usuario_id) WHERE revocada_en IS NULL;

CREATE TABLE IF NOT EXISTS token_un_uso (
  id uuid PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  tipo text NOT NULL,
  usuario_id uuid REFERENCES usuario(id),
  datos jsonb NOT NULL DEFAULT '{}',
  creado_en timestamptz NOT NULL,
  vence_en timestamptz NOT NULL,
  usado_en timestamptz,
  invalidado_en timestamptz
);

CREATE TABLE IF NOT EXISTS codigo_celular (
  id uuid PRIMARY KEY,
  usuario_id uuid NOT NULL REFERENCES usuario(id),
  numero text NOT NULL,
  canal text NOT NULL CHECK (canal IN ('sms','voz')),
  codigo_hash text NOT NULL,
  creado_en timestamptz NOT NULL,
  vence_en timestamptz NOT NULL,          -- PAR-27 vigencia congelada
  intentos_max int NOT NULL,              -- PAR-27 intentos congelados
  intentos int NOT NULL DEFAULT 0,
  invalidado_en timestamptz,
  usado_en timestamptz
);
-- Envíos por número y día calendario de la sede (PAR-32, S-108); también alimenta la alerta de bombeo
CREATE TABLE IF NOT EXISTS envio_codigo (
  id bigserial PRIMARY KEY,
  numero text NOT NULL,
  canal text NOT NULL,
  dia_sede date NOT NULL,
  hora_sede int NOT NULL,
  enviado_en timestamptz NOT NULL,
  exito boolean NOT NULL DEFAULT true
);
CREATE INDEX IF NOT EXISTS envio_codigo_numero_dia ON envio_codigo (numero, dia_sede);
CREATE INDEX IF NOT EXISTS envio_codigo_hora ON envio_codigo (dia_sede, hora_sede);

CREATE TABLE IF NOT EXISTS alerta (
  id bigserial PRIMARY KEY,
  tipo text NOT NULL,
  clave text NOT NULL,
  detalle jsonb NOT NULL DEFAULT '{}',
  creada_en timestamptz NOT NULL,
  UNIQUE (tipo, clave)
);

CREATE TABLE IF NOT EXISTS contador_fallos (
  correo text PRIMARY KEY,               -- correo digitado normalizado (S-102)
  fallos int NOT NULL DEFAULT 0,
  ultimo_fallo timestamptz,
  alerta_enviada_en timestamptz
);

CREATE TABLE IF NOT EXISTS consentimiento (
  id uuid PRIMARY KEY,
  usuario_id uuid NOT NULL REFERENCES usuario(id),
  tipo text NOT NULL CHECK (tipo IN ('datos','whatsapp')),
  version text,
  otorgado_en timestamptz NOT NULL,
  ip text,
  canal text,
  revocado_en timestamptz
);

CREATE TABLE IF NOT EXISTS aprobacion_mfa (
  id uuid PRIMARY KEY,
  objetivo_id uuid NOT NULL REFERENCES usuario(id),
  solicitante_id uuid NOT NULL REFERENCES usuario(id),
  aprobador_id uuid REFERENCES usuario(id),
  documento_verificado text NOT NULL,
  verificado_por text NOT NULL,
  motivo text NOT NULL,
  creada_en timestamptz NOT NULL,
  aprobada_en timestamptz,
  CHECK (aprobador_id IS NULL OR aprobador_id <> solicitante_id)
);

-- Tarifas y calendario
CREATE TABLE IF NOT EXISTS tarifa (
  id uuid PRIMARY KEY,
  especialidad_id uuid NOT NULL REFERENCES especialidad(id),
  sede_id uuid NOT NULL REFERENCES sede(id),
  valor int NOT NULL CHECK (valor > 0),
  vigente_desde date NOT NULL,
  UNIQUE (especialidad_id, sede_id, vigente_desde)
);
CREATE TABLE IF NOT EXISTS festivo (
  fecha date PRIMARY KEY,
  nombre text NOT NULL
);
CREATE TABLE IF NOT EXISTS mantenimiento (
  id serial PRIMARY KEY,
  inicio timestamptz NOT NULL,
  fin timestamptz NOT NULL
);

-- Agenda (HU-3.1)
CREATE TABLE IF NOT EXISTS plantilla_horario (
  id uuid PRIMARY KEY,
  medico_id uuid NOT NULL REFERENCES medico(id),
  sede_id uuid NOT NULL REFERENCES sede(id),
  especialidad_id uuid NOT NULL REFERENCES especialidad(id),
  duracion int NOT NULL CHECK (duracion BETWEEN 10 AND 120 AND duracion % 5 = 0),
  vigente_desde date NOT NULL,
  franjas jsonb NOT NULL,
  version int NOT NULL DEFAULT 1,
  actualizado_en timestamptz NOT NULL,
  UNIQUE (medico_id, sede_id, especialidad_id)
);
CREATE TABLE IF NOT EXISTS turno (
  id uuid PRIMARY KEY,
  medico_id uuid NOT NULL REFERENCES medico(id),
  sede_id uuid NOT NULL REFERENCES sede(id),
  especialidad_id uuid NOT NULL REFERENCES especialidad(id),
  plantilla_id uuid REFERENCES plantilla_horario(id),
  inicio timestamptz NOT NULL,
  fin timestamptz NOT NULL,
  estado text NOT NULL DEFAULT 'Libre' CHECK (estado IN ('Libre','Retenido','Ocupado','Bloqueado')),
  version int NOT NULL DEFAULT 1,
  -- 0 solapamientos del mismo médico, también entre sedes (S-28)
  EXCLUDE USING gist (medico_id WITH =, tstzrange(inicio, fin) WITH &&)
);
CREATE INDEX IF NOT EXISTS turno_busqueda ON turno (especialidad_id, sede_id, inicio) WHERE estado = 'Libre';

-- Trabajos (outbox transaccional y procesos programados que respetan el reloj)
CREATE TABLE IF NOT EXISTS trabajo (
  id bigserial PRIMARY KEY,
  tipo text NOT NULL,
  ejecutar_en timestamptz NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  estado text NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','hecho','fallido')),
  intentos int NOT NULL DEFAULT 0,
  ultimo_error text,
  clave_unica text UNIQUE,
  creado_en timestamptz NOT NULL DEFAULT now(),
  terminado_en timestamptz
);
CREATE INDEX IF NOT EXISTS trabajo_pendiente ON trabajo (ejecutar_en) WHERE estado = 'pendiente';

-- Registro de monitoreo (eventos operativos que no son auditoría)
CREATE TABLE IF NOT EXISTS monitoreo (
  id bigserial PRIMARY KEY,
  tipo text NOT NULL,
  detalle jsonb NOT NULL DEFAULT '{}',
  creado_en timestamptz NOT NULL
);

-- Auditoría de solo inserción, particionada por mes (HU-9.1, RNF-011)
CREATE TABLE IF NOT EXISTS auditoria (
  id uuid NOT NULL,
  utc timestamptz NOT NULL,
  hora_sede text NOT NULL,
  usuario_id uuid,
  rol text,
  ip text,
  accion text NOT NULL,
  entidad text,
  entidad_id text,
  sede_id uuid,
  antes jsonb,
  despues jsonb,
  resultado text NOT NULL CHECK (resultado IN ('Éxito','Denegado','Rechazado')),
  detalle jsonb,
  PRIMARY KEY (id, utc)
) PARTITION BY RANGE (utc);
CREATE TABLE IF NOT EXISTS auditoria_default PARTITION OF auditoria DEFAULT;

CREATE OR REPLACE FUNCTION crear_particiones_auditoria(desde date, hasta date) RETURNS void AS $$
DECLARE m date := date_trunc('month', desde)::date; nombre text;
BEGIN
  WHILE m <= hasta LOOP
    nombre := 'auditoria_' || to_char(m, 'YYYY_MM');
    IF NOT EXISTS (SELECT 1 FROM pg_class WHERE relname = nombre) THEN
      EXECUTE format('CREATE TABLE %I PARTITION OF auditoria FOR VALUES FROM (%L) TO (%L)', nombre, m, (m + interval '1 month')::date);
      EXECUTE format('GRANT SELECT, INSERT ON %I TO medireserva_app', nombre);
      EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON %I FROM medireserva_app', nombre);
    END IF;
    m := (m + interval '1 month')::date;
  END LOOP;
END $$ LANGUAGE plpgsql SECURITY DEFINER;

-- Purga de particiones con más de 5 años (RNF-011): nunca toca eventos de menos de 5 años
CREATE OR REPLACE FUNCTION purgar_auditoria(ahora timestamptz) RETURNS int AS $$
DECLARE r record; n int := 0; limite date := date_trunc('month', ahora - interval '5 years')::date;
BEGIN
  FOR r IN SELECT c.relname, to_date(substr(c.relname, 11), 'YYYY_MM') AS mes
           FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid JOIN pg_class p ON p.oid = i.inhparent
           WHERE p.relname = 'auditoria' AND c.relname ~ '^auditoria_\d{4}_\d{2}$' LOOP
    IF (r.mes + interval '1 month') <= limite THEN
      EXECUTE format('DROP TABLE %I', r.relname); n := n + 1;
    END IF;
  END LOOP;
  RETURN n;
END $$ LANGUAGE plpgsql SECURITY DEFINER;

-- Permisos del rol de la aplicación
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO medireserva_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO medireserva_app;
DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT c.relname FROM pg_class c WHERE c.relname = 'auditoria' OR c.relname LIKE 'auditoria\_%' AND c.relkind IN ('r','p') LOOP
    EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON %I FROM medireserva_app', r.relname);
  END LOOP;
END $$;
REVOKE INSERT, UPDATE, DELETE ON migracion FROM medireserva_app;
