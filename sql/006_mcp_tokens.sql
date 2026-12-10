-- Tokens personales para el Servidor MCP (/mcp/:user/:token)

CREATE TABLE IF NOT EXISTS uax.mcp_tokens (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  id_user      UUID NOT NULL UNIQUE REFERENCES uax.users(id) ON DELETE CASCADE,
  codigo       TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  token_enc    TEXT NOT NULL,
  label        TEXT NOT NULL DEFAULT 'Conexión MCP Personal',
  enabled      BOOLEAN NOT NULL DEFAULT TRUE,
  last_used_at TIMESTAMPTZ,
  calls_count  INTEGER NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_uax_mcp_tokens_codigo ON uax.mcp_tokens (codigo);
