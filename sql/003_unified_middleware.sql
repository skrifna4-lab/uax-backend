-- Migración 003: Unificación del Middleware UAX (Identidad + Voz Opus + Sesiones ERP/Aula)
-- Idempotente y 100% no destructiva respecto a datos existentes en uax.*

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Asegurar tablas base unificadas (por si se ejecuta en un entorno limpio)
CREATE TABLE IF NOT EXISTS uax.users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo TEXT NOT NULL UNIQUE,
  pass TEXT NOT NULL,
  activo BOOLEAN NOT NULL DEFAULT TRUE,
  etapa_registro SMALLINT NOT NULL DEFAULT 1,
  identidad_verificada BOOLEAN NOT NULL DEFAULT FALSE,
  voice_model_id TEXT NOT NULL DEFAULT 'kumanta',
  thinking_style TEXT NOT NULL DEFAULT 'analitico',
  ultimo_acceso_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS uax.user_info (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  id_user UUID NOT NULL UNIQUE REFERENCES uax.users(id) ON DELETE CASCADE,
  moodle_user_id INTEGER,
  nombres TEXT,
  apellidos TEXT,
  nombre_completo TEXT,
  nombre_key TEXT,
  identidad_custom_id TEXT,
  dni TEXT,
  edad INTEGER,
  fecha_nacimiento DATE,
  correo TEXT,
  telefono TEXT,
  direccion TEXT,
  imagen_url TEXT,
  imagen_path TEXT,
  sede TEXT,
  escuela TEXT,
  ciudad TEXT,
  pais TEXT,
  plan_estudio TEXT,
  condicion TEXT,
  ultimo_semestre TEXT,
  creditos TEXT,
  grupo_version TEXT,
  ciclo TEXT,
  modalidad TEXT,
  promedio_ppae TEXT,
  promedio_psa TEXT,
  semestre_seleccionado TEXT,
  datos_extra JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS uax.plataforma_conexiones (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  id_user UUID NOT NULL REFERENCES uax.users(id) ON DELETE CASCADE,
  plataforma TEXT NOT NULL CHECK (plataforma IN ('erp', 'aula')),
  platform_user TEXT,
  platform_pass TEXT,
  nombre_plataforma TEXT,
  nombres_plataforma TEXT,
  apellidos_plataforma TEXT,
  nombre_key TEXT,
  coincide_identidad BOOLEAN NOT NULL DEFAULT FALSE,
  coincidencia_tipo TEXT,
  token TEXT,
  conexion TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  estado TEXT NOT NULL DEFAULT 'activo' CHECK (estado IN ('activo', 'expirado', 'error')),
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_uax_user_plataforma UNIQUE (id_user, plataforma)
);

-- 2. Ampliar uax.users con preferencias de voz, estilo y etapa 4 (onboarding completo)
ALTER TABLE uax.users
  ADD COLUMN IF NOT EXISTS voice_model_id TEXT NOT NULL DEFAULT 'kumanta',
  ADD COLUMN IF NOT EXISTS thinking_style TEXT NOT NULL DEFAULT 'analitico',
  ADD COLUMN IF NOT EXISTS ultimo_acceso_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.table_constraints
    WHERE constraint_schema = 'uax'
      AND table_name = 'users'
      AND constraint_name = 'fk_uax_users_voice_model'
  ) THEN
    ALTER TABLE uax.users
      ADD CONSTRAINT fk_uax_users_voice_model
      FOREIGN KEY (voice_model_id)
      REFERENCES uax.modelos_voz(id)
      ON UPDATE CASCADE;
  END IF;
END $$;

ALTER TABLE uax.users DROP CONSTRAINT IF EXISTS chk_uax_users_etapa_registro;
ALTER TABLE uax.users
  ADD CONSTRAINT chk_uax_users_etapa_registro
  CHECK (etapa_registro IN (1, 2, 3, 4));

CREATE INDEX IF NOT EXISTS idx_uax_users_ultimo_acceso ON uax.users (ultimo_acceso_at DESC);
CREATE INDEX IF NOT EXISTS idx_uax_user_info_nombre_key ON uax.user_info (nombre_key);
CREATE INDEX IF NOT EXISTS idx_uax_conexiones_plataforma_estado ON uax.plataforma_conexiones (plataforma, estado);

-- 3. Ampliar Banco de Voces con soporte para Ogg Opus 24kbps ultra-comprimido
ALTER TABLE uax.voz_piezas_fijas
  ADD COLUMN IF NOT EXISTS opus_url TEXT,
  ADD COLUMN IF NOT EXISTS opus_path TEXT,
  ADD COLUMN IF NOT EXISTS opus_size_bytes BIGINT;

ALTER TABLE uax.voz_audios_cursos
  ADD COLUMN IF NOT EXISTS opus_url TEXT,
  ADD COLUMN IF NOT EXISTS opus_path TEXT,
  ADD COLUMN IF NOT EXISTS opus_size_bytes BIGINT;

-- 4. Recrear vista uax.v_usuarios_resumen conservando columnas previas y agregando preferencias
DROP VIEW IF EXISTS uax.v_usuarios_resumen;
CREATE VIEW uax.v_usuarios_resumen AS
SELECT
  u.id AS id_user,
  u.codigo,
  u.activo,
  u.etapa_registro,
  u.identidad_verificada,
  u.voice_model_id,
  u.thinking_style,
  u.ultimo_acceso_at,
  ui.moodle_user_id,
  ui.nombres,
  ui.apellidos,
  ui.nombre_completo,
  ui.nombre_key,
  ui.identidad_custom_id,
  ui.dni,
  ui.edad,
  ui.fecha_nacimiento,
  ui.correo,
  ui.telefono,
  ui.direccion,
  ui.imagen_url,
  ui.imagen_path,
  ui.sede,
  ui.escuela,
  ui.ciudad,
  ui.pais,
  ui.ciclo,
  ui.promedio_ppae,
  ui.promedio_psa,
  erp.estado AS erp_estado,
  erp.platform_user AS erp_user,
  erp.nombre_plataforma AS erp_nombre,
  erp.coincide_identidad AS erp_coincide,
  erp.coincidencia_tipo AS erp_coincidencia_tipo,
  erp.metadata AS erp_metadata,
  erp.updated_at AS erp_updated_at,
  aula.estado AS aula_estado,
  aula.platform_user AS aula_user,
  aula.nombre_plataforma AS aula_nombre,
  aula.coincide_identidad AS aula_coincide,
  aula.coincidencia_tipo AS aula_coincidencia_tipo,
  aula.metadata AS aula_metadata,
  aula.expires_at AS aula_expires_at,
  aula.updated_at AS aula_updated_at,
  (COALESCE(erp.estado, '') = 'activo' AND COALESCE(aula.estado, '') = 'activo') AS plataformas_completas,
  u.created_at,
  u.updated_at
FROM uax.users u
LEFT JOIN uax.user_info ui ON ui.id_user = u.id
LEFT JOIN uax.plataforma_conexiones erp ON erp.id_user = u.id AND erp.plataforma = 'erp'
LEFT JOIN uax.plataforma_conexiones aula ON aula.id_user = u.id AND aula.plataforma = 'aula';
