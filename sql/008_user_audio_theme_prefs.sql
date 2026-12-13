-- Migración 008: Preferencias de voz, notificaciones de solo texto y tema visual descargable

ALTER TABLE uax.users
  ADD COLUMN IF NOT EXISTS voice_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS voice_notifications_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS theme_id TEXT NOT NULL DEFAULT 'default',
  ADD COLUMN IF NOT EXISTS theme_mode TEXT NOT NULL DEFAULT 'dark';
