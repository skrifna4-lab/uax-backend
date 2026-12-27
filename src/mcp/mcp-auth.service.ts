import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { globalCache } from '../lib/cache.ts';
import { decryptText, encryptText } from '../lib/crypto.ts';
import { query } from '../lib/db.ts';
import { extendSessionLease } from '../services/keepalive.service.ts';
import { computeMcpVersionTag } from './mcp-file-proxy.service.ts';

const MCP_TOKEN_PREFIX = 'uax_mcp_';

interface McpTokenDbRow {
  id: string;
  id_user: string;
  codigo: string;
  token_hash: string;
  token_enc: string;
  label: string;
  enabled: boolean;
  last_used_at: string | null;
  calls_count: number;
  created_at: string;
  updated_at: string;
}

export interface McpConnectionPublic {
  active: boolean;
  id?: string;
  codigo?: string;
  token?: string;
  path?: string;
  label?: string;
  enabled?: boolean;
  last_used_at?: string | null;
  calls_count?: number;
  created_at?: string;
  updated_at?: string;
}

export interface VerifiedMcpContext {
  idUser: string;
  codigo: string;
  label: string;
  mcpVersionTag?: string;
}

function sha256Hex(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

function normalizeCodigo(raw: string): string {
  return raw.trim().toLowerCase();
}

function formatConnectionRow(row: McpTokenDbRow): McpConnectionPublic {
  const token = decryptText(row.token_enc);
  return {
    active: true,
    id: row.id,
    codigo: row.codigo,
    token,
    path: `/mcp/${encodeURIComponent(row.codigo)}/${encodeURIComponent(token)}`,
    label: row.label,
    enabled: row.enabled,
    last_used_at: row.last_used_at,
    calls_count: row.calls_count,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function getMcpConnectionForUser(idUser: string): Promise<McpConnectionPublic> {
  const { rows } = await query<McpTokenDbRow>(
    `SELECT id, id_user, codigo, token_hash, token_enc, label, enabled,
            last_used_at::text AS last_used_at, calls_count,
            created_at::text AS created_at, updated_at::text AS updated_at
     FROM uax.mcp_tokens
     WHERE id_user = $1 AND enabled = TRUE
     LIMIT 1`,
    [idUser],
  );
  const row = rows[0];
  if (!row) return { active: false };
  return formatConnectionRow(row);
}

export async function createOrRotateMcpToken(
  idUser: string,
  codigoRaw: string,
  opts?: { rotate?: boolean; label?: string },
): Promise<{ connection: McpConnectionPublic; created: boolean }> {
  const codigo = normalizeCodigo(codigoRaw);
  const label = opts?.label?.trim() || 'Conexión MCP Personal';

  if (!opts?.rotate) {
    const existing = await getMcpConnectionForUser(idUser);
    if (existing.active) {
      return { connection: existing, created: false };
    }
  }

  const rawToken = `${MCP_TOKEN_PREFIX}${randomBytes(24).toString('base64url')}`;
  const tokenHash = sha256Hex(rawToken);
  const tokenEnc = encryptText(rawToken);

  const { rows } = await query<McpTokenDbRow>(
    `INSERT INTO uax.mcp_tokens (id_user, codigo, token_hash, token_enc, label, enabled)
     VALUES ($1, $2, $3, $4, $5, TRUE)
     ON CONFLICT (id_user) DO UPDATE
       SET codigo     = EXCLUDED.codigo,
           token_hash = EXCLUDED.token_hash,
           token_enc  = EXCLUDED.token_enc,
           label      = COALESCE(NULLIF(EXCLUDED.label, ''), uax.mcp_tokens.label),
           enabled    = TRUE,
           updated_at = NOW()
     RETURNING id, id_user, codigo, token_hash, token_enc, label, enabled,
               last_used_at::text AS last_used_at, calls_count,
               created_at::text AS created_at, updated_at::text AS updated_at`,
    [idUser, codigo, tokenHash, tokenEnc, label],
  );

  globalCache.invalidatePrefix(`mcp:auth:${codigo}:`);
  globalCache.invalidatePrefix(`mcp:ver:${idUser}`);
  return { connection: formatConnectionRow(rows[0]!), created: true };
}

export async function revokeMcpToken(
  idUser: string,
): Promise<{ ok: true; revoked: boolean }> {
  const { rows } = await query<{ codigo: string }>(
    `DELETE FROM uax.mcp_tokens WHERE id_user = $1 RETURNING codigo`,
    [idUser],
  );
  for (const r of rows) {
    globalCache.invalidatePrefix(`mcp:auth:${normalizeCodigo(r.codigo)}:`);
  }
  globalCache.invalidatePrefix(`mcp:ver:${idUser}`);
  return { ok: true, revoked: rows.length > 0 };
}

const lastMcpTouchMs = new Map<string, number>();

function touchMcpUsageAsync(idUser: string): void {
  extendSessionLease(idUser);
  const now = Date.now();
  const prev = lastMcpTouchMs.get(idUser) ?? 0;
  if (now - prev < 30_000) return;
  lastMcpTouchMs.set(idUser, now);
  void query(
    `UPDATE uax.mcp_tokens
     SET last_used_at = NOW(), calls_count = calls_count + 1
     WHERE id_user = $1`,
    [idUser],
  ).catch(() => {});
}

export async function verifyMcpPathToken(
  codigoRaw: string,
  tokenRaw: string,
): Promise<VerifiedMcpContext | null> {
  const codigo = normalizeCodigo(codigoRaw || '');
  const token = (tokenRaw || '').trim();
  if (!codigo || !token || !token.startsWith(MCP_TOKEN_PREFIX)) {
    return null;
  }

  const presentedHash = sha256Hex(token);
  const cacheKey = `mcp:auth:${codigo}:${presentedHash}`;

  const { value } = await globalCache.getOrFetch<{
    idUser: string;
    codigo: string;
    tokenHash: string;
    label: string;
  } | null>(
    cacheKey,
    5 * 60 * 1000,
    async () => {
      const { rows } = await query<{
        id_user: string;
        codigo: string;
        token_hash: string;
        label: string;
      }>(
        `SELECT m.id_user, m.codigo, m.token_hash, m.label
         FROM uax.mcp_tokens m
         JOIN uax.users u ON u.id = m.id_user
         WHERE m.codigo = $1 AND m.token_hash = $2 AND m.enabled = TRUE AND u.activo = TRUE
         LIMIT 1`,
        [codigo, presentedHash],
      );
      const r = rows[0];
      if (!r) return null;
      return {
        idUser: r.id_user,
        codigo: r.codigo,
        tokenHash: r.token_hash,
        label: r.label,
      };
    },
  );

  if (!value) return null;

  const a = Buffer.from(presentedHash, 'utf8');
  const b = Buffer.from(value.tokenHash, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return null;
  }

  touchMcpUsageAsync(value.idUser);
  return {
    idUser: value.idUser,
    codigo: value.codigo,
    label: value.label,
    mcpVersionTag: computeMcpVersionTag(value.tokenHash),
  };
}
