import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { z } from 'zod';
import { query } from '../lib/db.ts';
import { MCP_TOOLS } from '../mcp/mcp-tools.ts';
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

let cachedApkBinary: { key: string; bytes: Buffer } | null = null;

function loadApkBuffer(apkPath: string, sizeBytes: number, sha256: string): Buffer {
  const cacheKey = `${apkPath}:${sizeBytes}:${sha256}`;
  if (cachedApkBinary && cachedApkBinary.key === cacheKey) {
    return cachedApkBinary.bytes;
  }
  const bytes = readFileSync(apkPath);
  cachedApkBinary = { key: cacheKey, bytes };
  return bytes;
}

async function handleApkDownload(c: any, isHead: boolean) {
  const fileName = String(c.req.param('filename') || '').trim();
  if (!fileName || !fileName.toLowerCase().endsWith('.apk') || fileName.includes('..') || fileName.includes('/')) {
    return c.json({ ok: false, error: 'Nombre de APK inválido' }, 400);
  }

  const manifest = readReleaseManifest();
  if (manifest.cdnUrl && /^https:\/\//i.test(manifest.cdnUrl)) {
    return new Response(null, {
      status: 302,
      headers: {
        Location: manifest.cdnUrl,
        'Cache-Control': 'no-store, no-cache, must-revalidate',
      },
    });
  }

  const info = getActiveApkInfo();
  if (!info) {
    return c.json({ ok: false, error: 'No hay ningún APK publicado todavía' }, 404);
  }

  const downloadName = fileName === 'uax-latest.apk' ? info.downloadFilename : fileName;
  const etag = `"${info.manifest.sha256 || info.sizeBytes}"`;
  const baseHeaders: Record<string, string> = {
    'Content-Type': 'application/vnd.android.package-archive',
    'Accept-Ranges': 'bytes',
    ETag: etag,
    'Content-Disposition': `attachment; filename="${downloadName}"`,
    'Cache-Control': 'no-store, no-cache, must-revalidate',
  };

  if (isHead) {
    return new Response(null, {
      status: 200,
      headers: {
        ...baseHeaders,
        'Content-Length': String(info.sizeBytes),
      },
    });
  }

  const buf = loadApkBuffer(info.apkPath, info.sizeBytes, info.manifest.sha256 || '');
  const total = buf.byteLength;
  const rangeHeader = c.req.header('range') || c.req.header('Range');

  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(String(rangeHeader).trim());
    if (!match) {
      return new Response(null, {
        status: 416,
        headers: { ...baseHeaders, 'Content-Range': `bytes */${total}` },
      });
    }

    const startRaw = match[1];
    const endRaw = match[2];
    let start = 0;
    let end = total - 1;

    if (startRaw === '' && endRaw === '') {
      return new Response(null, {
        status: 416,
        headers: { ...baseHeaders, 'Content-Range': `bytes */${total}` },
      });
    }

    if (startRaw === '') {
      const suffixLen = Number(endRaw);
      if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
        return new Response(null, {
          status: 416,
          headers: { ...baseHeaders, 'Content-Range': `bytes */${total}` },
        });
      }
      start = Math.max(0, total - suffixLen);
      end = total - 1;
    } else {
      start = Number(startRaw);
      end = endRaw ? Math.min(total - 1, Number(endRaw)) : total - 1;
    }

    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || start > end) {
      return new Response(null, {
        status: 416,
        headers: { ...baseHeaders, 'Content-Range': `bytes */${total}` },
      });
    }

    const slice = buf.subarray(start, end + 1);
    return new Response(slice as unknown as BodyInit, {
      status: 206,
      headers: {
        ...baseHeaders,
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Content-Length': String(slice.byteLength),
      },
    });
  }

  return new Response(buf as unknown as BodyInit, {
    status: 200,
    headers: {
      ...baseHeaders,
      'Content-Length': String(total),
    },
  });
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
      mcpTools: MCP_TOOLS.length,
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
  const cdnUrl = String(form.get('cdnUrl') || '').trim() || undefined;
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
      cdnUrl,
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
