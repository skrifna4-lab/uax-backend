import { Hono } from 'hono';
import { z } from 'zod';
import { query } from '../lib/db.ts';
import { getTaskMonitorStats } from '../services/notifications.service.ts';
import {
  type AdminAuthEnv,
  getActiveApkInfo,
  listReleaseDiskFiles,
  parseChangelogLines,
  publishNewApkRelease,
  readReleaseManifest,
  removeHistoryEntry,
  requireAdminPublishAuth,
  signAdminPublishToken,
  verifyAdminCredentials,
} from '../services/releases.service.ts';

const adminLoginSchema = z.object({
  username: z.string().trim().min(1),
  password: z.string().min(1),
});

// ============================================================
// Rutas públicas de distribución OTA (/version.json, /apk/*)
// ============================================================
export const releasesPublicRoutes = new Hono();

releasesPublicRoutes.get('/version.json', (c) => {
  const manifest = readReleaseManifest();
  return new Response(JSON.stringify(manifest, null, 2), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
    },
  });
});

releasesPublicRoutes.get('/releases/version.json', (c) => {
  const manifest = readReleaseManifest();
  return new Response(JSON.stringify(manifest, null, 2), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
    },
  });
});

async function handleApkDownload(c: any, isHead: boolean) {
  const fileName = String(c.req.param('filename') || '').trim();
  if (!fileName || !fileName.toLowerCase().endsWith('.apk') || fileName.includes('..') || fileName.includes('/')) {
    return c.json({ ok: false, error: 'Nombre de APK inválido' }, 400);
  }

  const info = getActiveApkInfo();
  if (!info) {
    return c.json({ ok: false, error: 'No hay ningún APK publicado todavía' }, 404);
  }

  const downloadName = fileName === 'uax-latest.apk' ? info.downloadFilename : fileName;
  const headers: Record<string, string> = {
    'Content-Type': 'application/vnd.android.package-archive',
    'Content-Length': String(info.sizeBytes),
    'Content-Disposition': `attachment; filename="${downloadName}"`,
    'Cache-Control': 'no-store, no-cache, must-revalidate',
  };

  if (isHead) {
    return new Response(null, { status: 200, headers });
  }

  return new Response(Bun.file(info.apkPath), { status: 200, headers });
}

releasesPublicRoutes.get('/apk/:filename', (c) => handleApkDownload(c, false));
releasesPublicRoutes.on('HEAD', '/apk/:filename', (c) => handleApkDownload(c, true));

// ============================================================
// API de Releases y Consola de Publicación (/api/v1/releases/*)
// ============================================================
export const releasesApiRoutes = new Hono<AdminAuthEnv>();

releasesApiRoutes.get('/', (c) => {
  const manifest = readReleaseManifest();
  return c.json({
    ok: true,
    manifest,
    metrics: {
      modules: 6,
      mcpTools: 9,
      voices: 4,
      dbTables: 20,
      zeroDowntimeOta: true,
    },
  });
});

releasesApiRoutes.post('/auth/login', async (c) => {
  const raw = await c.req.json().catch(() => null);
  const parsed = adminLoginSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Ingresa usuario y contraseña' }, 400);
  }

  if (!verifyAdminCredentials(parsed.data.username, parsed.data.password)) {
    return c.json({ ok: false, error: 'Credenciales de publicación incorrectas' }, 401);
  }

  const { token, expiresAt } = signAdminPublishToken(parsed.data.username);
  return c.json({
    ok: true,
    user: parsed.data.username,
    token,
    expiresAt,
  });
});

releasesApiRoutes.get('/admin/status', requireAdminPublishAuth, async (c) => {
  const manifest = readReleaseManifest();
  const diskFiles = listReleaseDiskFiles();
  let registeredDevices = 0;
  try {
    const devRes = await query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM uax.push_devices WHERE enabled = TRUE`,
    );
    registeredDevices = Number(devRes.rows[0]?.count || 0);
  } catch {
    registeredDevices = 0;
  }

  return c.json({
    ok: true,
    adminUser: c.get('adminUser'),
    uptimeSeconds: Math.round(process.uptime()),
    manifest,
    diskFiles,
    registeredDevices,
    monitor: getTaskMonitorStats(),
  });
});

releasesApiRoutes.post('/publish', requireAdminPublishAuth, async (c) => {
  let form: FormData;
  try {
    form = await c.req.formData();
  } catch {
    return c.json({ ok: false, error: 'Envía un formulario multipart/form-data válido' }, 400);
  }

  const fileEntry = form.get('apk');
  if (!fileEntry || typeof fileEntry === 'string') {
    return c.json({ ok: false, error: 'Falta el archivo binario .apk en el campo "apk"' }, 400);
  }

  const version = String(form.get('version') || '').trim();
  const versionCodeRaw = Number(form.get('versionCode') || 0);
  const packageId = String(form.get('packageId') || '').trim() || undefined;
  const changelogRaw = String(form.get('changelog') || '').trim();
  const notifyRaw = String(form.get('notifyUsers') || 'false').trim().toLowerCase();
  const notifyUsers = notifyRaw === 'true' || notifyRaw === '1' || notifyRaw === 'on';

  const bytes = new Uint8Array(await fileEntry.arrayBuffer());
  const changelog = parseChangelogLines(changelogRaw);

  try {
    const result = await publishNewApkRelease({
      fileBytes: bytes,
      originalFilename: fileEntry.name,
      version,
      versionCode: versionCodeRaw,
      changelog,
      packageId,
      notifyUsers,
    });

    return c.json({
      ok: true,
      message: `UAX v${result.manifest.version} (Build ${result.manifest.versionCode}) publicada sin reiniciar el servidor`,
      manifest: result.manifest,
      deletedOldApks: result.deletedOldApks,
      diskFiles: listReleaseDiskFiles(),
      pushScheduled: result.pushScheduled,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : 'Error publicando nueva versión APK' },
      400,
    );
  }
});

releasesApiRoutes.delete('/history/:versionCode', requireAdminPublishAuth, (c) => {
  const code = Number(c.req.param('versionCode'));
  if (!Number.isFinite(code) || code <= 0) {
    return c.json({ ok: false, error: 'versionCode inválido' }, 400);
  }
  try {
    const manifest = removeHistoryEntry(Math.trunc(code));
    return c.json({ ok: true, manifest });
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : 'No se pudo eliminar del historial' },
      400,
    );
  }
});
