import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import type { MiddlewareHandler } from 'hono';
import { env } from '../config/env.ts';
import { query } from '../lib/db.ts';
import { mapConcurrent } from '../lib/http-pool.ts';
import { sendPushToUser } from './notifications.service.ts';

export interface ReleaseHistoryEntry {
  version: string;
  versionCode: number;
  releaseDate: string;
  sizeMB: string;
  file: string;
  changelog: string[];
}

export interface ReleaseManifest {
  appName: string;
  packageId: string;
  version: string;
  versionCode: number;
  releaseDate: string;
  sizeBytes: number;
  sizeMB: string;
  sha256: string;
  apkUrl: string;
  cdnUrl?: string;
  changelog: string[];
  history: ReleaseHistoryEntry[];
}

export interface AdminTokenPayload {
  role: 'admin_publish';
  user: string;
  iat: number;
  exp: number;
}

export type AdminAuthEnv = {
  Variables: {
    adminUser: string;
  };
};

const ADMIN_TOKEN_PREFIX = 'uax_adm';
const ADMIN_TOKEN_TTL_SECONDS = 12 * 60 * 60; // 12 horas
const MAX_HISTORY_ENTRIES = 50;
const MIN_APK_BYTES = 100 * 1024; // 100 KB
const MAX_APK_BYTES = 250 * 1024 * 1024; // 250 MB

export function getBackendRootDir(): string {
  return resolve(import.meta.dir, '..', '..');
}

export function getReleasesDir(): string {
  const configured = env.RELEASES_DIR?.trim();
  const dir = configured
    ? isAbsolute(configured)
      ? configured
      : resolve(getBackendRootDir(), configured)
    : join(getBackendRootDir(), 'releases');
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export function getPublicWebDir(): string {
  return join(getBackendRootDir(), 'public');
}

function getSigningKey(): Buffer {
  return Buffer.from(env.VAULT_ENCRYPTION_KEY, 'hex');
}

function safeStrEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function verifyAdminCredentials(username: string, password: string): boolean {
  const expectedUser = env.ADMIN_PUBLISH_USER.trim();
  const expectedPass = env.ADMIN_PUBLISH_PASS;
  return safeStrEqual(username.trim(), expectedUser) && safeStrEqual(password, expectedPass);
}

export function signAdminPublishToken(username: string): { token: string; expiresAt: string } {
  const now = Math.floor(Date.now() / 1000);
  const payload: AdminTokenPayload = {
    role: 'admin_publish',
    user: username.trim(),
    iat: now,
    exp: now + ADMIN_TOKEN_TTL_SECONDS,
  };
  const bodyB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', getSigningKey())
    .update(`${ADMIN_TOKEN_PREFIX}.${bodyB64}`)
    .digest('base64url');
  return {
    token: `${ADMIN_TOKEN_PREFIX}.${bodyB64}.${sig}`,
    expiresAt: new Date(payload.exp * 1000).toISOString(),
  };
}

export function verifyAdminPublishToken(token: string): AdminTokenPayload | null {
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== ADMIN_TOKEN_PREFIX) return null;
  const [, bodyB64, sigB64] = parts;
  if (!bodyB64 || !sigB64) return null;

  const expectedSig = createHmac('sha256', getSigningKey())
    .update(`${ADMIN_TOKEN_PREFIX}.${bodyB64}`)
    .digest('base64url');

  if (!safeStrEqual(sigB64, expectedSig)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(bodyB64, 'base64url').toString('utf8'),
    ) as AdminTokenPayload;
    if (parsed.role !== 'admin_publish' || !parsed.user) return null;
    if (typeof parsed.exp !== 'number' || parsed.exp <= Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export const requireAdminPublishAuth: MiddlewareHandler<AdminAuthEnv> = async (c, next) => {
  const auth = c.req.header('authorization') || '';
  const match = auth.match(/^Bearer\s+(.+)$/i);
  const xPublishToken = c.req.header('x-publish-token')?.trim() || '';
  const candidateToken = match?.[1]?.trim() || xPublishToken;

  if (!candidateToken) {
    return c.json({ ok: false, error: 'Se requiere token de administrador' }, 401);
  }

  const permanentToken = env.ADMIN_PUBLISH_TOKEN?.trim() || '';
  if (permanentToken && safeStrEqual(candidateToken, permanentToken)) {
    c.set('adminUser', 'cli-token');
    await next();
    return;
  }

  const payload = verifyAdminPublishToken(candidateToken);
  if (!payload) {
    return c.json({ ok: false, error: 'Sesión de publicación inválida o expirada' }, 401);
  }
  c.set('adminUser', payload.user);
  await next();
};

export function readReleaseManifest(): ReleaseManifest {
  const dir = getReleasesDir();
  const manifestPath = join(dir, 'version.json');
  const publicBase = (env.RELEASES_PUBLIC_URL || 'https://mine-pc.skrifna.uk').replace(/\/+$/, '');

  if (existsSync(manifestPath)) {
    try {
      const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as Partial<ReleaseManifest>;
      return {
        appName: parsed.appName || 'UAX',
        packageId: parsed.packageId || 'uax.uax',
        version: parsed.version || '0.0.0',
        versionCode: Number(parsed.versionCode || 0),
        releaseDate: parsed.releaseDate || new Date().toISOString().slice(0, 10),
        sizeBytes: Number(parsed.sizeBytes || 0),
        sizeMB: parsed.sizeMB || '0.00',
        sha256: parsed.sha256 || '',
        apkUrl: parsed.apkUrl || `${publicBase}/apk/uax-latest.apk`,
        cdnUrl: typeof parsed.cdnUrl === 'string' && parsed.cdnUrl.trim() ? parsed.cdnUrl.trim() : undefined,
        changelog: Array.isArray(parsed.changelog) ? parsed.changelog.map(String) : [],
        history: Array.isArray(parsed.history) ? parsed.history : [],
      };
    } catch {
      // Fallback si version.json está corrupto
    }
  }

  return {
    appName: 'UAX',
    packageId: 'uax.uax',
    version: '0.0.0',
    versionCode: 0,
    releaseDate: new Date().toISOString().slice(0, 10),
    sizeBytes: 0,
    sizeMB: '0.00',
    sha256: '',
    apkUrl: `${publicBase}/apk/uax-latest.apk`,
    changelog: ['Sin publicaciones registradas aún.'],
    history: [],
  };
}

export function getActiveApkInfo() {
  const dir = getReleasesDir();
  const apkPath = join(dir, 'uax-latest.apk');
  if (!existsSync(apkPath)) return null;
  const st = statSync(apkPath);
  if (!st.isFile() || st.size <= 0) return null;
  const manifest = readReleaseManifest();
  return {
    apkPath,
    sizeBytes: st.size,
    downloadFilename:
      manifest.version && manifest.version !== '0.0.0'
        ? `uax-v${manifest.version.replace(/[^0-9A-Za-z._-]/g, '')}.apk`
        : 'uax-latest.apk',
    manifest,
  };
}

export function listReleaseDiskFiles(): Array<{ name: string; sizeBytes: number }> {
  const dir = getReleasesDir();
  const out: Array<{ name: string; sizeBytes: number }> = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    try {
      const st = statSync(full);
      if (st.isFile()) out.push({ name, sizeBytes: st.size });
    } catch {
      // ignorar
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function writeManifestAtomic(manifest: ReleaseManifest): void {
  const dir = getReleasesDir();
  const target = join(dir, 'version.json');
  const tmp = join(dir, `.version-${randomUUID()}.json.tmp`);
  writeFileSync(tmp, JSON.stringify(manifest, null, 2), 'utf8');
  renameSync(tmp, target);
}

let releaseTableReadyPromise: Promise<void> | null = null;

async function ensureReleaseManifestTable(): Promise<void> {
  if (!releaseTableReadyPromise) {
    releaseTableReadyPromise = query(
      `CREATE TABLE IF NOT EXISTS uax.release_manifests (
        key TEXT PRIMARY KEY,
        manifest JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
    )
      .then(() => undefined)
      .catch((err) => {
        releaseTableReadyPromise = null;
        throw err;
      });
  }
  await releaseTableReadyPromise;
}

/**
 * Persiste el manifiesto de release activo en PostgreSQL para sobrevivir
 * reinicios y redespliegues en contenedores efímeros.
 */
export async function saveReleaseManifestToDb(manifest: ReleaseManifest): Promise<void> {
  try {
    await ensureReleaseManifestTable();
    await query(
      `INSERT INTO uax.release_manifests (key, manifest, updated_at)
       VALUES ('latest', $1::jsonb, NOW())
       ON CONFLICT (key) DO UPDATE
         SET manifest = EXCLUDED.manifest,
             updated_at = NOW()`,
      [JSON.stringify(manifest)],
    );
  } catch (err) {
    console.warn('[releases-db]', err instanceof Error ? err.message : String(err));
  }
}

/**
 * Sincroniza al arranque el manifiesto en disco con PostgreSQL, priorizando
 * el versionCode mayor (o el que incluye cdnUrl cuando empatan).
 */
export async function hydrateReleaseManifestFromDb(): Promise<ReleaseManifest> {
  const diskManifest = readReleaseManifest();
  try {
    await ensureReleaseManifestTable();
    const { rows } = await query<{ manifest: ReleaseManifest }>(
      `SELECT manifest FROM uax.release_manifests WHERE key = 'latest' LIMIT 1`,
    );
    const dbManifest = rows[0]?.manifest;
    if (dbManifest && typeof dbManifest === 'object' && dbManifest.version) {
      const dbCode = Number(dbManifest.versionCode || 0);
      const diskCode = Number(diskManifest.versionCode || 0);
      const dbHasCdn = typeof dbManifest.cdnUrl === 'string' && dbManifest.cdnUrl.trim().length > 0;
      const diskHasCdn = typeof diskManifest.cdnUrl === 'string' && diskManifest.cdnUrl.trim().length > 0;

      if (dbCode > diskCode || (dbCode === diskCode && dbHasCdn && !diskHasCdn)) {
        writeManifestAtomic(dbManifest);
        return dbManifest;
      }
    }
    if (diskManifest.versionCode > 0) {
      await saveReleaseManifestToDb(diskManifest);
    }
  } catch (err) {
    console.warn('[releases-db]', err instanceof Error ? err.message : String(err));
  }
  return diskManifest;
}

export function parseChangelogLines(raw: string): string[] {
  return raw
    .split(/\r?\n|;/)
    .map((s) => s.replace(/^[-*•]\s*/, '').trim())
    .filter(Boolean);
}

async function broadcastUpdatePush(version: string, firstNote: string): Promise<{
  usersTargeted: number;
  sentUsers: number;
}> {
  const { rows } = await query<{ id_user: string }>(
    `SELECT DISTINCT id_user FROM uax.push_devices WHERE enabled = TRUE`,
  );
  if (rows.length === 0) return { usersTargeted: 0, sentUsers: 0 };

  let sentUsers = 0;
  await mapConcurrent(rows, 4, async ({ id_user }) => {
    try {
      const res = await sendPushToUser(id_user, {
        tipo: 'app_update',
        title: `Nueva actualización UAX v${version}`,
        body: firstNote || 'Ya disponible en Mi Perfil → Actualizar.',
        route: '/actualizar',
        urgent: false,
        metadata: { version },
      });
      if (res.sentCount > 0) sentUsers++;
    } catch {
      // No interrumpir broadcast a otros dispositivos
    }
  });

  return { usersTargeted: rows.length, sentUsers };
}

export async function publishNewApkRelease(input: {
  fileBytes: Uint8Array;
  originalFilename?: string;
  version: string;
  versionCode: number;
  changelog: string[];
  packageId?: string;
  cdnUrl?: string;
  notifyUsers?: boolean;
}): Promise<{
  manifest: ReleaseManifest;
  deletedOldApks: string[];
  pushScheduled: boolean;
}> {
  const bytes = input.fileBytes;
  if (!bytes || bytes.byteLength < MIN_APK_BYTES) {
    throw new Error('El archivo APK es demasiado pequeño o está vacío (mínimo 100 KB).');
  }
  if (bytes.byteLength > MAX_APK_BYTES) {
    throw new Error('El archivo APK supera el límite máximo de 250 MB.');
  }
  // Validar magic bytes PK\x03\x04 (todo .apk es un contenedor ZIP)
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
    throw new Error('El archivo subido no tiene una firma ZIP/APK válida.');
  }

  const cleanVersion = input.version.trim();
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(cleanVersion)) {
    throw new Error('Versión inválida. Usa formato semántico como 3.6.2');
  }
  const versionCode = Math.trunc(Number(input.versionCode));
  if (!Number.isFinite(versionCode) || versionCode <= 0) {
    throw new Error('versionCode debe ser un entero positivo.');
  }

  const changelog =
    input.changelog.length > 0
      ? input.changelog
      : [`Actualización UAX v${cleanVersion} con mejoras recientes.`];

  const dir = getReleasesDir();
  const tmpApkPath = join(dir, `.uax-upload-${randomUUID()}.apk.tmp`);
  const finalApkPath = join(dir, 'uax-latest.apk');

  try {
    await Bun.write(tmpApkPath, bytes);
    renameSync(tmpApkPath, finalApkPath);
  } catch (err) {
    try {
      if (existsSync(tmpApkPath)) unlinkSync(tmpApkPath);
    } catch {}
    throw err;
  }

  // Limpiar cualquier APK anterior (uax-v*.apk) para conservar SOLO uax-latest.apk en disco
  const deletedOldApks: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'uax-latest.apk' || name === 'version.json') continue;
    if (name.toLowerCase().endsWith('.apk') || name.toLowerCase().endsWith('.apk.tmp')) {
      try {
        unlinkSync(join(dir, name));
        deletedOldApks.push(name);
      } catch {
        // Ignorar si algún descriptor sigue leyéndose brevemente
      }
    }
  }

  const sizeBytes = bytes.byteLength;
  const sizeMB = (sizeBytes / (1024 * 1024)).toFixed(2);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const releaseDate = new Date().toISOString().slice(0, 10);
  const prev = readReleaseManifest();
  const publicBase = (env.RELEASES_PUBLIC_URL || 'https://uax.skrifna.uk').replace(/\/+$/, '');
  const cleanCdnUrl = input.cdnUrl && /^https:\/\//i.test(input.cdnUrl.trim()) ? input.cdnUrl.trim() : undefined;

  const newEntry: ReleaseHistoryEntry = {
    version: cleanVersion,
    versionCode,
    releaseDate,
    sizeMB,
    file: `uax-v${cleanVersion}.apk`,
    changelog,
  };

  const mergedHistory = [
    newEntry,
    ...(prev.history || []).filter((h) => Number(h.versionCode) !== versionCode && h.version !== cleanVersion),
  ].slice(0, MAX_HISTORY_ENTRIES);

  const manifest: ReleaseManifest = {
    appName: prev.appName || 'UAX',
    packageId: input.packageId?.trim() || prev.packageId || 'uax.uax',
    version: cleanVersion,
    versionCode,
    releaseDate,
    sizeBytes,
    sizeMB,
    sha256,
    apkUrl: `${publicBase}/apk/uax-latest.apk`,
    ...(cleanCdnUrl ? { cdnUrl: cleanCdnUrl } : {}),
    changelog,
    history: mergedHistory,
  };

  writeManifestAtomic(manifest);
  await saveReleaseManifestToDb(manifest);

  const pushScheduled = input.notifyUsers === true;
  if (pushScheduled) {
    void broadcastUpdatePush(cleanVersion, changelog[0] || '').catch((err) => {
      console.warn('[releases-push]', err instanceof Error ? err.message : String(err));
    });
  }

  return { manifest, deletedOldApks, pushScheduled };
}

export function removeHistoryEntry(versionCode: number): ReleaseManifest {
  const current = readReleaseManifest();
  if (Number(current.versionCode) === versionCode) {
    throw new Error('No se puede eliminar del historial la versión activa actual.');
  }
  const next: ReleaseManifest = {
    ...current,
    history: (current.history || []).filter((h) => Number(h.versionCode) !== versionCode),
  };
  writeManifestAtomic(next);
  void saveReleaseManifestToDb(next);
  return next;
}

export function resolveSafePublicFile(relPath: string): { path: string; mime: string } | null {
  const pubDir = getPublicWebDir();
  const cleanRel = relPath.replace(/^\/+/, '');
  const resolved = resolve(pubDir, cleanRel);
  if (!resolved.startsWith(pubDir) || !existsSync(resolved)) return null;
  try {
    const st = statSync(resolved);
    if (!st.isFile()) return null;
  } catch {
    return null;
  }

  const name = basename(resolved).toLowerCase();
  const mime = name.endsWith('.html')
    ? 'text/html; charset=utf-8'
    : name.endsWith('.css')
      ? 'text/css; charset=utf-8'
      : name.endsWith('.js')
        ? 'application/javascript; charset=utf-8'
        : name.endsWith('.svg')
          ? 'image/svg+xml'
          : name.endsWith('.json')
            ? 'application/json; charset=utf-8'
            : name.endsWith('.png')
              ? 'image/png'
              : name.endsWith('.webp')
                ? 'image/webp'
                : name.endsWith('.jpg') || name.endsWith('.jpeg')
                  ? 'image/jpeg'
                  : 'application/octet-stream';

  return { path: resolved, mime };
}
