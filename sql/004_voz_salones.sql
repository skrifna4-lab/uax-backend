-- Migración 004: Banco de Voces para Salones y Aulas (Pabellones A, B, C)
CREATE TABLE IF NOT EXISTS uax.voz_audios_salones (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_key TEXT NOT NULL,
  salon_label TEXT NOT NULL,
  pabellon TEXT NOT NULL,
  numero TEXT NOT NULL,
  voice_model_id TEXT NOT NULL REFERENCES uax.modelos_voz(id) ON DELETE CASCADE ON UPDATE CASCADE,
  texto_usado TEXT NOT NULL,
  audio_url TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'audio/mpeg',
  duration_ms INTEGER,
  size_bytes BIGINT NOT NULL DEFAULT 0,
  opus_url TEXT,
  opus_path TEXT,
  opus_size_bytes BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_voz_audios_salones UNIQUE (salon_key, voice_model_id)
);

CREATE INDEX IF NOT EXISTS idx_voz_audios_salones_voice ON uax.voz_audios_salones (voice_model_id);
CREATE INDEX IF NOT EXISTS idx_voz_audios_salones_pabellon ON uax.voz_audios_salones (pabellon, numero);

DROP TRIGGER IF EXISTS trg_uax_voz_audios_salones_updated_at ON uax.voz_audios_salones;
CREATE TRIGGER trg_uax_voz_audios_salones_updated_at
  BEFORE UPDATE ON uax.voz_audios_salones
  FOR EACH ROW
  EXECUTE FUNCTION uax.set_updated_at();
