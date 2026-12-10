-- UAX Voice Bank Schema Migration (schema: uax)
-- Preserves existing tables (users, user_info, plataforma_conexiones, etc.)

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE SCHEMA IF NOT EXISTS uax;

CREATE OR REPLACE FUNCTION uax.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

-- 1. Catálogo de modelos de voz activos en la aplicación
CREATE TABLE IF NOT EXISTS uax.modelos_voz (
  id TEXT PRIMARY KEY,
  nombre_visible TEXT NOT NULL,
  descripcion TEXT,
  activo BOOLEAN NOT NULL DEFAULT TRUE,
  es_default BOOLEAN NOT NULL DEFAULT FALSE,
  orden INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Piezas fijas por modelo de voz (bloques horarios y frases de sistema)
CREATE TABLE IF NOT EXISTS uax.voz_piezas_fijas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  voice_model_id TEXT NOT NULL REFERENCES uax.modelos_voz(id) ON DELETE CASCADE,
  categoria TEXT NOT NULL CHECK (categoria IN ('horario_bloque', 'frase_sistema')),
  clave TEXT NOT NULL,
  texto TEXT NOT NULL,
  audio_url TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'audio/mpeg',
  duration_ms INTEGER,
  size_bytes BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (voice_model_id, categoria, clave)
);

-- 3. Diccionario global compartido de cursos
CREATE TABLE IF NOT EXISTS uax.catalogo_cursos (
  curso_key TEXT PRIMARY KEY,
  moodle_course_id TEXT,
  nombre_oficial TEXT NOT NULL,
  texto_locucion TEXT NOT NULL,
  docente_ref TEXT,
  aliases TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Audios generados por curso y modelo de voz
CREATE TABLE IF NOT EXISTS uax.voz_audios_cursos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  curso_key TEXT NOT NULL REFERENCES uax.catalogo_cursos(curso_key) ON DELETE CASCADE,
  voice_model_id TEXT NOT NULL REFERENCES uax.modelos_voz(id) ON DELETE CASCADE,
  texto_usado TEXT NOT NULL,
  audio_url TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'audio/mpeg',
  duration_ms INTEGER,
  size_bytes BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (curso_key, voice_model_id)
);

-- Índices
CREATE INDEX IF NOT EXISTS idx_voz_piezas_voice ON uax.voz_piezas_fijas (voice_model_id, categoria);
CREATE INDEX IF NOT EXISTS idx_voz_audios_cursos_voice ON uax.voz_audios_cursos (voice_model_id);
CREATE INDEX IF NOT EXISTS idx_catalogo_cursos_moodle_id ON uax.catalogo_cursos (moodle_course_id);

-- Triggers updated_at
DROP TRIGGER IF EXISTS trg_uax_modelos_voz_updated_at ON uax.modelos_voz;
CREATE TRIGGER trg_uax_modelos_voz_updated_at
  BEFORE UPDATE ON uax.modelos_voz
  FOR EACH ROW EXECUTE FUNCTION uax.set_updated_at();

DROP TRIGGER IF EXISTS trg_uax_voz_piezas_updated_at ON uax.voz_piezas_fijas;
CREATE TRIGGER trg_uax_voz_piezas_updated_at
  BEFORE UPDATE ON uax.voz_piezas_fijas
  FOR EACH ROW EXECUTE FUNCTION uax.set_updated_at();

DROP TRIGGER IF EXISTS trg_uax_catalogo_cursos_updated_at ON uax.catalogo_cursos;
CREATE TRIGGER trg_uax_catalogo_cursos_updated_at
  BEFORE UPDATE ON uax.catalogo_cursos
  FOR EACH ROW EXECUTE FUNCTION uax.set_updated_at();

DROP TRIGGER IF EXISTS trg_uax_voz_audios_cursos_updated_at ON uax.voz_audios_cursos;
CREATE TRIGGER trg_uax_voz_audios_cursos_updated_at
  BEFORE UPDATE ON uax.voz_audios_cursos
  FOR EACH ROW EXECUTE FUNCTION uax.set_updated_at();

-- Permisos seguros para roles de Supabase
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT USAGE ON SCHEMA uax TO service_role;
    GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA uax TO service_role;
    GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA uax TO service_role;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    GRANT USAGE ON SCHEMA uax TO authenticated;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    GRANT USAGE ON SCHEMA uax TO anon;
  END IF;
END
$$;

-- Semilla idempotente de modelos de voz activos
INSERT INTO uax.modelos_voz (id, nombre_visible, descripcion, activo, es_default, orden)
VALUES
  ('kumanta', 'Kumanta', 'Voz recomendada UAX', TRUE, TRUE, 1),
  ('ultron', 'Ultron', 'Voz estilo Ultron', TRUE, FALSE, 2),
  ('comic', 'Comic', 'Voz estilo Comic', TRUE, FALSE, 3),
  ('rubi', 'Rubí', 'Voz estilo Rubí', TRUE, FALSE, 4)
ON CONFLICT (id) DO UPDATE SET
  nombre_visible = EXCLUDED.nombre_visible,
  descripcion = EXCLUDED.descripcion,
  activo = EXCLUDED.activo,
  es_default = EXCLUDED.es_default,
  orden = EXCLUDED.orden;

-- Semilla idempotente de los 6 cursos iniciales
INSERT INTO uax.catalogo_cursos (curso_key, moodle_course_id, nombre_oficial, texto_locucion, docente_ref, aliases)
VALUES
  (
    'calculo_ii',
    '27553',
    'Cálculo II',
    'La clase es de Cálculo dos.',
    'SONCO CANDIA, WILBER',
    ARRAY['CALCULO II', 'CALCULO 2', 'Cálculo II', '27553']
  ),
  (
    'estadistica_ii',
    '27565',
    'Estadística II',
    'La clase es de Estadística dos.',
    'CHOQUEHUANCA QUIÑONES, JHON DARWIN',
    ARRAY['ESTADISTICA II', 'ESTADISTICA 2', 'Estadística II', '27565']
  ),
  (
    'fisica',
    '27552',
    'Física',
    'La clase es de Física.',
    'FLOREZ TINTA, VLADIMIR',
    ARRAY['FISICA', 'Física', '27552']
  ),
  (
    'gestion_de_procesos_de_negocio',
    '27564',
    'Gestión de Procesos de Negocio',
    'La clase es de Gestión de Procesos de Negocio.',
    'CHOQUEHUANCA QUIÑONES, JHON DARWIN',
    ARRAY['GESTION DE PROCESOS DE NEGOCIO', 'Gestión de Procesos de Negocio', '27564']
  ),
  (
    'investigacion_operativa_i',
    '27566',
    'Investigación Operativa I',
    'La clase es de Investigación Operativa uno.',
    'CHOQUEHUANCA QUIÑONES, JHON DARWIN',
    ARRAY['INVESTIGACION OPERATIVA I', 'INVESTIGACION OPERATIVA 1', 'Investigación Operativa I', '27566']
  ),
  (
    'matematica_discreta',
    '27555',
    'Matemática Discreta',
    'La clase es de Matemática Discreta.',
    'QUISPE CHOQQUE, DAVID SALOMON',
    ARRAY['MATEMATICA DISCRETA', 'Matemática Discreta', '27555']
  )
ON CONFLICT (curso_key) DO UPDATE SET
  moodle_course_id = EXCLUDED.moodle_course_id,
  nombre_oficial = EXCLUDED.nombre_oficial,
  texto_locucion = EXCLUDED.texto_locucion,
  docente_ref = EXCLUDED.docente_ref,
  aliases = EXCLUDED.aliases;
