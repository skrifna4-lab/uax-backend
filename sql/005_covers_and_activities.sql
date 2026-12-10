-- ============================================================
-- 005_covers_and_activities.sql
-- Caché persistente de portadas Pinterest y actividades sincronizadas
-- ============================================================

CREATE TABLE IF NOT EXISTS uax.pinterest_covers (
  query_key    TEXT PRIMARY KEY,
  query_raw    TEXT NOT NULL,
  source_url   TEXT,
  cover_url    TEXT NOT NULL,
  storage_path TEXT,
  width        INT,
  height       INT,
  size_bytes   INT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS uax.user_activities (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  id_user      UUID NOT NULL REFERENCES uax.users(id) ON DELETE CASCADE,
  client_id    TEXT,
  course_id    TEXT,
  course_name  TEXT,
  kind         TEXT NOT NULL DEFAULT 'actividad',
  title        TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  due_label    TEXT NOT NULL DEFAULT '',
  time_range   TEXT NOT NULL DEFAULT '',
  modality     TEXT NOT NULL DEFAULT 'Personal',
  accent       TEXT NOT NULL DEFAULT 'blue',
  completed    BOOLEAN NOT NULL DEFAULT FALSE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_activities_user_client
  ON uax.user_activities (id_user, client_id)
  WHERE client_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_user_activities_user_updated
  ON uax.user_activities (id_user, kind, completed, updated_at DESC);
