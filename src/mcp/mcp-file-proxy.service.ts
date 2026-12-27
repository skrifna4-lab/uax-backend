import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { env } from '../config/env.ts';
import { globalCache } from '../lib/cache.ts';
import { query } from '../lib/db.ts';
import { sanitizeZipEntryPath } from '../lib/zip.ts';
import { normalizeCampusLink } from '../services/aula.service.ts';

const FILE_TOKEN_PREFIX = 'uaxf1';
const ZIP_TOKEN_PREFIX = 'uaxz1';
const DEFAULT_LINK_TTL_SEC = 24 * 60 * 60; // 24 horas
export const MAX_ZIP_FILES = 25;

export interface SignedFilePayload {
  u: string; // idUser
  p: string; // Moodle /pluginfile.php/... path + search (sin host ni wstoken)
  n: string; // filename legible
  mv?: string; // hash corto de versión del token MCP (invalida links si el usuario revoca MCP)
  exp: number;
}

export interface SignedZipPayload {
  u: string; // idUser
  z: string; // nombre del .zip
  f: Array<[string, string]>; // [moodlePathAndSearch, entryPathInZip]
  mv?: string; // hash corto del token MCP
  exp: number;
}

export interface PublicFileLinks {
  name: string;
  download_url: string;
  preview_url: string;
  file_token: string;
  expires_at: string;
}

function getProxySigningKey(): Buffer {
  return createHmac('sha256', Buffer.from(env.VAULT_ENCRYPTION_KEY, 'hex'))
    .update('uax-mcp-file-proxy-v1')
    .digest();
}

function signBody(prefix: string, bodyB64: string): string {
  return createHmac('sha256', getProxySigningKey())
    .update(`${prefix}.${bodyB64}`)
    .digest('base64url');
}

function safeEqualStr(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

export function computeMcpVersionTag(tokenHash: string): string {
  return createHash('sha256').update(tokenHash, 'utf8').digest('base64url').slice(0, 8);
}

export function canonicalizeMoodleFilePath(rawUrl: string): string | null {
  if (!rawUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim(), 'https://campus.uandina.edu.pe');
  } catch {
    return null;
  }
  parsed.pathname = parsed.pathname.replace(/^\/webservice\/pluginfile\.php\//, '/pluginfile.php/');
  parsed.searchParams.delete('token');
  const safe = normalizeCampusLink(parsed.toString());
  if (!safe) return null;
  const finalUrl = new URL(safe);
  if (
    !finalUrl.pathname.startsWith('/pluginfile.php/') &&
    !finalUrl.pathname.startsWith('/webservice/pluginfile.php/')
  ) {
    return null;
  }
  return `${finalUrl.pathname}${finalUrl.search}`;
}

export function sanitizeDownloadFilename(rawName: string, fallback = 'archivo'): string {
  const cleaned = String(rawName || '')
    .replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
  return cleaned || fallback;
}

export function encodeFilenameForUrl(rawName: string, fallback = 'archivo'): string {
  const safe = sanitizeDownloadFilename(rawName, fallback).replace(/ /g, '_');
  return encodeURIComponent(safe);
}

export function signFileDownloadToken(input: {
  idUser: string;
  moodleUrl: string;
  filename: string;
  mcpVersionTag?: string;
  ttlSeconds?: number;
}): { token: string; filename: string; expiresAt: string } | null {
  const path = canonicalizeMoodleFilePath(input.moodleUrl);
  if (!path) return null;

  const filename = sanitizeDownloadFilename(input.filename || decodeURIComponent(path.split('/').pop() || 'archivo'));
  const exp = Math.floor(Date.now() / 1000) + (input.ttlSeconds ?? DEFAULT_LINK_TTL_SEC);
  const payload: SignedFilePayload = {
    u: input.idUser,
    p: path,
    n: filename,
    ...(input.mcpVersionTag ? { mv: input.mcpVersionTag } : {}),
    exp,
  };
  const bodyB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signBody(FILE_TOKEN_PREFIX, bodyB64);
  return {
    token: `${FILE_TOKEN_PREFIX}.${bodyB64}.${sig}`,
    filename,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

export function verifyFileDownloadToken(token: string): SignedFilePayload | null {
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== FILE_TOKEN_PREFIX) return null;
  const [, bodyB64, sigB64] = parts;
  if (!bodyB64 || !sigB64) return null;

  if (!safeEqualStr(sigB64, signBody(FILE_TOKEN_PREFIX, bodyB64))) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(bodyB64, 'base64url').toString('utf8'),
    ) as Partial<SignedFilePayload>;
    if (!parsed.u || !parsed.p || typeof parsed.exp !== 'number') return null;
    if (Math.floor(Date.now() / 1000) >= parsed.exp) return null;
    if (!canonicalizeMoodleFilePath(parsed.p)) return null;
    return {
      u: parsed.u,
      p: parsed.p,
      n: sanitizeDownloadFilename(parsed.n || 'archivo'),
      ...(parsed.mv ? { mv: String(parsed.mv) } : {}),
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

export function buildSignedFileLinks(input: {
  baseUrl: string;
  idUser: string;
  moodleUrl: string;
  filename: string;
  mcpVersionTag?: string;
  ttlSeconds?: number;
}): PublicFileLinks | null {
  const signed = signFileDownloadToken(input);
  if (!signed) return null;
  const cleanBase = input.baseUrl.replace(/\/+$/, '');
  const encodedName = encodeFilenameForUrl(signed.filename);
  const downloadUrl = `${cleanBase}/dl/f/${signed.token}/${encodedName}`;
  return {
    name: signed.filename,
    download_url: downloadUrl,
    preview_url: `${downloadUrl}?inline=1`,
    file_token: signed.token,
    expires_at: signed.expiresAt,
  };
}

export function signZipBundleToken(input: {
  idUser: string;
  zipName: string;
  files: Array<{ moodleUrl: string; entryName: string }>;
  mcpVersionTag?: string;
  ttlSeconds?: number;
}): {
  token: string;
  zipFilename: string;
  includedCount: number;
  truncated: boolean;
  expiresAt: string;
} | null {
  const validEntries: Array<[string, string]> = [];
  const seenPaths = new Set<string>();
  let truncated = false;

  for (const f of input.files) {
    const path = canonicalizeMoodleFilePath(f.moodleUrl);
    if (!path || seenPaths.has(path)) continue;
    if (validEntries.length >= MAX_ZIP_FILES) {
      truncated = true;
      break;
    }
    seenPaths.add(path);
    validEntries.push([path, sanitizeZipEntryPath(f.entryName, `archivo_${validEntries.length + 1}`)]);
  }

  if (validEntries.length === 0) return null;

  const rawZipName = sanitizeDownloadFilename(input.zipName || 'archivos_uax.zip', 'archivos_uax.zip');
  const zipFilename = rawZipName.toLowerCase().endsWith('.zip') ? rawZipName : `${rawZipName}.zip`;
  const exp = Math.floor(Date.now() / 1000) + (input.ttlSeconds ?? DEFAULT_LINK_TTL_SEC);

  const payload: SignedZipPayload = {
    u: input.idUser,
    z: zipFilename,
    f: validEntries,
    ...(input.mcpVersionTag ? { mv: input.mcpVersionTag } : {}),
    exp,
  };

  const deflated = deflateRawSync(Buffer.from(JSON.stringify(payload), 'utf8'));
  const bodyB64 = deflated.toString('base64url');
  const sig = signBody(ZIP_TOKEN_PREFIX, bodyB64);

  return {
    token: `${ZIP_TOKEN_PREFIX}.${bodyB64}.${sig}`,
    zipFilename,
    includedCount: validEntries.length,
    truncated,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

export function verifyZipBundleToken(token: string): SignedZipPayload | null {
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== ZIP_TOKEN_PREFIX) return null;
  const [, bodyB64, sigB64] = parts;
  if (!bodyB64 || !sigB64) return null;

  if (!safeEqualStr(sigB64, signBody(ZIP_TOKEN_PREFIX, bodyB64))) return null;

  try {
    const raw = inflateRawSync(Buffer.from(bodyB64, 'base64url'), {
      maxOutputLength: 64 * 1024,
    });
    const parsed = JSON.parse(raw.toString('utf8')) as Partial<SignedZipPayload>;
    if (!parsed.u || !Array.isArray(parsed.f) || typeof parsed.exp !== 'number') return null;
    if (Math.floor(Date.now() / 1000) >= parsed.exp) return null;
    const files: Array<[string, string]> = [];
    for (const pair of parsed.f) {
      if (!Array.isArray(pair) || typeof pair[0] !== 'string' || typeof pair[1] !== 'string') continue;
      if (!canonicalizeMoodleFilePath(pair[0])) continue;
      files.push([pair[0], sanitizeZipEntryPath(pair[1])]);
    }
    if (files.length === 0) return null;
    const rawZipName = sanitizeDownloadFilename(parsed.z || 'archivos_uax.zip', 'archivos_uax.zip');
    return {
      u: parsed.u,
      z: rawZipName.toLowerCase().endsWith('.zip') ? rawZipName : `${rawZipName}.zip`,
      f: files.slice(0, MAX_ZIP_FILES),
      ...(parsed.mv ? { mv: String(parsed.mv) } : {}),
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

export async function verifyMcpVersionTagActive(
  idUser: string,
  mvTag?: string,
): Promise<boolean> {
  if (!mvTag) return true;
  const cacheKey = `mcp:ver:${idUser}`;
  const { value } = await globalCache.getOrFetch<string | null>(
    cacheKey,
    5 * 60 * 1000,
    async () => {
      const { rows } = await query<{ token_hash: string }>(
        `SELECT m.token_hash
         FROM uax.mcp_tokens m
         JOIN uax.users u ON u.id = m.id_user
         WHERE m.id_user = $1 AND m.enabled = TRUE AND u.activo = TRUE
         LIMIT 1`,
        [idUser],
      );
      const hash = rows[0]?.token_hash;
      return hash ? computeMcpVersionTag(hash) : null;
    },
  );
  if (!value) return false;
  return safeEqualStr(value, mvTag);
}

export function extractFileTokenFromInput(raw: string): SignedFilePayload | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (s.startsWith(`${FILE_TOKEN_PREFIX}.`)) {
    return verifyFileDownloadToken(s);
  }
  const m = s.match(/\/dl\/f\/(uaxf1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/);
  if (m?.[1]) {
    return verifyFileDownloadToken(m[1]);
  }
  return null;
}

export function buildContentDisposition(
  filename: string,
  mode: 'attachment' | 'inline',
): string {
  const safe = sanitizeDownloadFilename(filename);
  const asciiFallback = safe
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9._ -]/g, '_')
    .trim() || 'archivo';
  const encodedUtf8 = encodeURIComponent(safe);
  return `${mode}; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
}
