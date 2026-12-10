-- UAX Backend Schema Migration (schema: uax)
-- Idempotent migration for PostgreSQL / Supavisor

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

-- 1. Estudiantes / perfiles de usuario
CREATE TABLE IF NOT EXISTS uax.estudiantes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo_uac TEXT UNIQUE,
  moodle_user_id TEXT UNIQUE,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  display_name TEXT NOT NULL,
  email TEXT,
  avatar_url TEXT,
  voice_id TEXT NOT NULL DEFAULT 'kumanta',
  thinking_style TEXT NOT NULL DEFAULT 'analitico',
  onboarding_done BOOLEAN NOT NULL DEFAULT FALSE,
  permissions_granted BOOLEAN NOT NULL DEFAULT FALSE,
  profile_done BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Sesiones vinculadas de Moodle y ERP (cookies cifradas con AES-256-GCM)
CREATE TABLE IF NOT EXISTS uax.sesiones_plataforma (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  estudiante_id UUID NOT NULL REFERENCES uax.estudiantes(id) ON DELETE CASCADE,
  plataforma TEXT NOT NULL CHECK (plataforma IN ('moodle', 'erp')),
  session_cookie_enc TEXT NOT NULL,
  dominio TEXT,
  last_url TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (estudiante_id, plataforma)
);

-- 3. Cursos matriculados (horario, asistencia y promedio)
CREATE TABLE IF NOT EXISTS uax.cursos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  estudiante_id UUID NOT NULL REFERENCES uax.estudiantes(id) ON DELETE CASCADE,
  external_id TEXT,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  professor TEXT,
  progress INTEGER NOT NULL DEFAULT 0 CHECK (progress >= 0 AND progress <= 100),
  schedule_short TEXT,
  theme TEXT NOT NULL DEFAULT 'blue',
  credits INTEGER NOT NULL DEFAULT 4,
  room TEXT,
  attendance_pct NUMERIC(5,2) NOT NULL DEFAULT 100,
  absences INTEGER NOT NULL DEFAULT 0,
  grade_average NUMERIC(4,2),
  periodo TEXT,
  raw_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Tareas, informes, exámenes y actividades
CREATE TABLE IF NOT EXISTS uax.tareas_actividades (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  estudiante_id UUID NOT NULL REFERENCES uax.estudiantes(id) ON DELETE CASCADE,
  curso_id UUID REFERENCES uax.cursos(id) ON DELETE SET NULL,
  external_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('tarea', 'informe', 'examen', 'actividad', 'urgente')),
  badge TEXT,
  title TEXT NOT NULL,
  description TEXT,
  due_at TIMESTAMPTZ,
  due_label TEXT,
  modality TEXT,
  accent TEXT NOT NULL DEFAULT 'blue',
  image_url TEXT,
  completed BOOLEAN NOT NULL DEFAULT FALSE,
  urgent BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Apuntes del portafolio
CREATE TABLE IF NOT EXISTS uax.apuntes_portafolio (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  estudiante_id UUID NOT NULL REFERENCES uax.estudiantes(id) ON DELETE CASCADE,
  curso_id UUID REFERENCES uax.cursos(id) ON DELETE SET NULL,
  title TEXT,
  content TEXT NOT NULL,
  tags TEXT[] NOT NULL DEFAULT '{}',
  attachment_url TEXT,
  attachment_path TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. Registro de archivos subidos a Supabase Storage (bucket uax u otros)
CREATE TABLE IF NOT EXISTS uax.archivos_storage (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  estudiante_id UUID REFERENCES uax.estudiantes(id) ON DELETE SET NULL,
  bucket TEXT NOT NULL DEFAULT 'uax',
  storage_path TEXT NOT NULL,
  public_url TEXT NOT NULL,
  original_name TEXT,
  mime_type TEXT,
  size_bytes BIGINT,
  folder TEXT NOT NULL DEFAULT 'general',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (bucket, storage_path)
);

-- Índices útiles
CREATE INDEX IF NOT EXISTS idx_sesiones_estudiante ON uax.sesiones_plataforma (estudiante_id);
CREATE INDEX IF NOT EXISTS idx_cursos_estudiante ON uax.cursos (estudiante_id);
CREATE INDEX IF NOT EXISTS idx_tareas_estudiante ON uax.tareas_actividades (estudiante_id);
CREATE INDEX IF NOT EXISTS idx_apuntes_estudiante ON uax.apuntes_portafolio (estudiante_id);
CREATE INDEX IF NOT EXISTS idx_archivos_bucket_folder ON uax.archivos_storage (bucket, folder);
CREATE INDEX IF NOT EXISTS idx_archivos_estudiante ON uax.archivos_storage (estudiante_id);

-- Triggers para updated_at
DROP TRIGGER IF EXISTS trg_uax_estudiantes_updated_at ON uax.estudiantes;
CREATE TRIGGER trg_uax_estudiantes_updated_at
  BEFORE UPDATE ON uax.estudiantes
  FOR EACH ROW EXECUTE FUNCTION uax.set_updated_at();

DROP TRIGGER IF EXISTS trg_uax_sesiones_updated_at ON uax.sesiones_plataforma;
CREATE TRIGGER trg_uax_sesiones_updated_at
  BEFORE UPDATE ON uax.sesiones_plataforma
  FOR EACH ROW EXECUTE FUNCTION uax.set_updated_at();

DROP TRIGGER IF EXISTS trg_uax_cursos_updated_at ON uax.cursos;
CREATE TRIGGER trg_uax_cursos_updated_at
  BEFORE UPDATE ON uax.cursos
  FOR EACH ROW EXECUTE FUNCTION uax.set_updated_at();

DROP TRIGGER IF EXISTS trg_uax_tareas_updated_at ON uax.tareas_actividades;
CREATE TRIGGER trg_uax_tareas_updated_at
  BEFORE UPDATE ON uax.tareas_actividades
  FOR EACH ROW EXECUTE FUNCTION uax.set_updated_at();

DROP TRIGGER IF EXISTS trg_uax_apuntes_updated_at ON uax.apuntes_portafolio;
CREATE TRIGGER trg_uax_apuntes_updated_at
  BEFORE UPDATE ON uax.apuntes_portafolio
  FOR EACH ROW EXECUTE FUNCTION uax.set_updated_at();

-- Permisos seguros para roles de Supabase si existen
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT USAGE ON SCHEMA uax TO service_role;
    GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA uax TO service_role;
    GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA uax TO service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA uax GRANT ALL ON TABLES TO service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA uax GRANT ALL ON SEQUENCES TO service_role;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    GRANT USAGE ON SCHEMA uax TO authenticated;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    GRANT USAGE ON SCHEMA uax TO anon;
  END IF;
END
$$;
