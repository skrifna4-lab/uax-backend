-- Migración 007: Notificaciones Push FCM, Historial Anti-Spam y Avisos Compuestos de Voz

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Dispositivos móviles registrados para recibir notificaciones FCM
CREATE TABLE IF NOT EXISTS uax.push_devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  id_user UUID NOT NULL REFERENCES uax.users(id) ON DELETE CASCADE,
  fcm_token TEXT NOT NULL UNIQUE,
  platform TEXT NOT NULL DEFAULT 'android',
  device_label TEXT,
  app_version TEXT,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_uax_push_devices_user_enabled
  ON uax.push_devices (id_user, enabled);

DROP TRIGGER IF EXISTS trg_uax_push_devices_updated_at ON uax.push_devices;
CREATE TRIGGER trg_uax_push_devices_updated_at
  BEFORE UPDATE ON uax.push_devices
  FOR EACH ROW EXECUTE FUNCTION uax.set_updated_at();

-- 2. Registro de notificaciones enviadas con clave de deduplicación única por usuario
CREATE TABLE IF NOT EXISTS uax.notificaciones_enviadas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  id_user UUID NOT NULL REFERENCES uax.users(id) ON DELETE CASCADE,
  dedupe_key TEXT NOT NULL,
  tipo TEXT NOT NULL,
  course_id INTEGER,
  course_key TEXT,
  course_name TEXT,
  cmid INTEGER,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  audio_url TEXT,
  status TEXT NOT NULL DEFAULT 'sent',
  fcm_message_id TEXT,
  error_message TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_uax_notif_user_dedupe UNIQUE (id_user, dedupe_key)
);

CREATE INDEX IF NOT EXISTS idx_uax_notificaciones_user_sent
  ON uax.notificaciones_enviadas (id_user, sent_at DESC);

-- 3. Caché global de audios compuestos (intro fija + nombre de curso + cierre fijo)
CREATE TABLE IF NOT EXISTS uax.voz_avisos_compuestos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  voice_model_id TEXT NOT NULL REFERENCES uax.modelos_voz(id) ON DELETE CASCADE,
  alert_kind TEXT NOT NULL,
  curso_key TEXT NOT NULL,
  audio_url TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  size_bytes BIGINT NOT NULL DEFAULT 0,
  duration_ms INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_uax_voz_aviso_compuesto UNIQUE (voice_model_id, alert_kind, curso_key)
);

CREATE INDEX IF NOT EXISTS idx_uax_voz_avisos_lookup
  ON uax.voz_avisos_compuestos (voice_model_id, alert_kind, curso_key);
