import { Hono } from 'hono';
import { z } from 'zod';
import { env } from '../config/env.ts';
import { type AuthEnv, requireUserAuth } from '../lib/auth-token.ts';
import { buildSignedFileLinks } from '../mcp/mcp-file-proxy.service.ts';
import {
  AulaError,
  cancelWatch,
  downloadAulaFile,
  getActivityPreview,
  getAulaAutologinUrl,
  getAulaCourses,
  getAulaGeneral,
  getCourseCompetencies,
  getCourseGrades,
  getCourseParticipants,
  getCourseStructure,
  getCourseOverview,
  getWatchFile,
  invalidateAulaCache,
  listWatches,
  pingAulaWebSession,
  prepareAssignment,
  prepareRemoveAssignment,
  removeAssignment,
  scanAulaRadar,
  stageWatch,
  submitAssignment,
} from '../services/aula.service.ts';
import { getDecryptedConnection } from '../services/uax-db.service.ts';
import { resolveTaskCover } from '../services/pinterest.service.ts';

const submitFilesSchema = z
  .object({
    ticket: z.string().min(1),
    files: z
      .array(
        z.object({
          name: z.string().min(1),
          data: z.string().min(1),
          mime: z.string().optional(),
        }),
      )
      .max(10)
      .default([]),
    remove_files: z.array(z.string().min(1)).max(20).optional().default([]),
  })
  .refine((d) => d.files.length > 0 || d.remove_files.length > 0, {
    message: 'Agrega al menos un archivo nuevo o quita un archivo existente.',
  });

const removeSchema = z.object({
  ticket: z.string().min(1),
});

const shareFileLinkSchema = z.object({
  url: z.string().trim().min(1),
  name: z.string().trim().max(180).optional(),
  ttl_hours: z.coerce.number().min(1).max(48).optional().default(24),
});

const watchStageSchema = z
  .object({
    course_id: z.coerce.number().int().positive(),
    activity_id: z.coerce.number().int().positive(),
    files: z
      .array(
        z.object({
          name: z.string().min(1),
          data: z.string().min(1),
          mime: z.string().optional(),
        }),
      )
      .max(5)
      .default([]),
    keep_file_names: z.array(z.string().min(1)).max(5).optional().default([]),
    confirmed: z.literal(true),
  })
  .refine((d) => d.files.length > 0 || d.keep_file_names.length > 0, {
    message: 'Agrega al menos un archivo o conserva uno existente en cola.',
  });

export const aulaRoutes = new Hono<AuthEnv>();

aulaRoutes.use('*', requireUserAuth);

aulaRoutes.onError((err, c) => {
  if (err instanceof AulaError) {
    return c.json(
      {
        ok: false,
        error: err.message,
        ...(err.code ? { code: err.code } : {}),
        ...(err.waitSeconds !== undefined ? { waitSeconds: err.waitSeconds } : {}),
      },
      err.status as 400,
    );
  }
  console.error('[aula-route:error]', err);
  return c.json(
    { ok: false, error: err instanceof Error ? err.message : 'Error interno Aula Virtual' },
    500,
  );
});

aulaRoutes.get('/cursos', async (c) => {
  const { idUser } = c.get('authUser');
  const refresh = c.req.query('refresh') === '1';
  const result = await getAulaCourses(idUser, { forceRefresh: refresh });
  return c.json({ ok: true, ...result });
});

aulaRoutes.get('/radar', async (c) => {
  const { idUser } = c.get('authUser');
  const refresh = c.req.query('refresh') === '1';
  const includePast = c.req.query('includePast') === '1';
  const concurrencyRaw = Number.parseInt(c.req.query('concurrency') || '24', 10);
  const courseIdRaw = Number.parseInt(c.req.query('courseId') || '', 10);
  const result = await scanAulaRadar(idUser, {
    forceRefresh: refresh,
    includePast,
    concurrency: Number.isFinite(concurrencyRaw) ? concurrencyRaw : 24,
    courseId: Number.isFinite(courseIdRaw) && courseIdRaw > 0 ? courseIdRaw : undefined,
  });
  return c.json({ ok: true, ...result });
});

aulaRoutes.get('/curso/:courseId/structure', async (c) => {
  const { idUser } = c.get('authUser');
  const refresh = c.req.query('refresh') === '1';
  const data = await getCourseStructure(idUser, c.req.param('courseId'), refresh);
  return c.json({ ok: true, ...data });
});

aulaRoutes.get('/curso/:courseId/overview', async (c) => {
  const { idUser } = c.get('authUser');
  const mods = c.req.query('modnames')?.split(',').filter(Boolean);
  const data = await getCourseOverview(idUser, c.req.param('courseId'), mods);
  return c.json({ ok: true, ...data });
});

aulaRoutes.get('/curso/:courseId/participants', async (c) => {
  const { idUser } = c.get('authUser');
  const page = c.req.query('page') || '0';
  const refresh = c.req.query('refresh') === '1';
  const data = await getCourseParticipants(idUser, c.req.param('courseId'), page, refresh);
  return c.json({ ok: true, ...data });
});

aulaRoutes.get('/curso/:courseId/grades', async (c) => {
  const { idUser } = c.get('authUser');
  const refresh = c.req.query('refresh') === '1';
  const data = await getCourseGrades(idUser, c.req.param('courseId'), refresh);
  return c.json({ ok: true, ...data });
});

aulaRoutes.get('/curso/:courseId/competencies', async (c) => {
  const { idUser } = c.get('authUser');
  const data = await getCourseCompetencies(idUser, c.req.param('courseId'));
  return c.json({ ok: true, ...data });
});

aulaRoutes.get('/curso/:courseId/activity', async (c) => {
  const { idUser } = c.get('authUser');
  const id = c.req.query('id') || '';
  const refresh = c.req.query('refresh') === '1';
  const data = await getActivityPreview(idUser, c.req.param('courseId'), id, refresh);
  return c.json({ ok: true, ...data });
});

aulaRoutes.get('/curso/:courseId/assignment', async (c) => {
  const { idUser } = c.get('authUser');
  const id = c.req.query('id') || '';
  const data = await prepareAssignment(idUser, c.req.param('courseId'), id);
  return c.json({ ok: true, ...data });
});

aulaRoutes.post('/curso/:courseId/assignment', async (c) => {
  const { idUser } = c.get('authUser');
  const id = c.req.query('id') || '';
  const body = await c.req.json().catch(() => null);
  const parsed = submitFilesSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload inválido', details: parsed.error.flatten() }, 400);
  }
  const data = await submitAssignment(
    idUser,
    c.req.param('courseId'),
    id,
    parsed.data.ticket,
    parsed.data.files,
    { removeFiles: parsed.data.remove_files },
  );
  return c.json({ ok: true, ...data });
});

aulaRoutes.get('/curso/:courseId/assignment/remove', async (c) => {
  const { idUser } = c.get('authUser');
  const id = c.req.query('id') || '';
  const data = await prepareRemoveAssignment(idUser, c.req.param('courseId'), id);
  return c.json({ ok: true, ...data });
});

aulaRoutes.post('/curso/:courseId/assignment/remove', async (c) => {
  const { idUser } = c.get('authUser');
  const id = c.req.query('id') || '';
  const body = await c.req.json().catch(() => null);
  const parsed = removeSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Falta ticket de anulación' }, 400);
  }
  const data = await removeAssignment(idUser, c.req.param('courseId'), id, parsed.data.ticket);
  return c.json({ ok: true, ...data });
});

aulaRoutes.get('/watch', (c) => {
  const { idUser } = c.get('authUser');
  return c.json({ ok: true, ...listWatches(idUser) });
});

aulaRoutes.post('/watch', async (c) => {
  const { idUser } = c.get('authUser');
  const body = await c.req.json().catch(() => null);
  const parsed = watchStageSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload de vigilancia inválido', details: parsed.error.flatten() }, 400);
  }
  const watch = await stageWatch(idUser, parsed.data);
  return c.json({ ok: true, watch });
});

aulaRoutes.delete('/watch/:watchId', (c) => {
  const { idUser } = c.get('authUser');
  const res = cancelWatch(idUser, c.req.param('watchId'));
  return c.json(res);
});

aulaRoutes.get('/watch/:watchId/file', async (c) => {
  const { idUser } = c.get('authUser');
  const watchId = c.req.param('watchId');
  const name = c.req.query('name') || undefined;
  const rawIdx = c.req.query('index');
  const index = rawIdx !== undefined && rawIdx !== '' ? Number(rawIdx) : undefined;
  const file = await getWatchFile(idUser, watchId, name, index);
  const safeName = file.filename.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 160) || 'archivo';
  return new Response(new Uint8Array(file.bytes), {
    status: 200,
    headers: {
      'Content-Type': file.contentType,
      'Content-Disposition': `attachment; filename="${safeName}"`,
      'Content-Length': String(file.bytes.byteLength),
      'Cache-Control': 'no-store',
    },
  });
});

aulaRoutes.get('/general', async (c) => {
  const { idUser } = c.get('authUser');
  const kind = (c.req.query('kind') || '') as 'calendar' | 'grades' | 'notifications' | 'messages';
  if (!['calendar', 'grades', 'notifications', 'messages'].includes(kind)) {
    return c.json(
      { ok: false, error: 'Parámetro ?kind= debe ser calendar, grades, notifications o messages.' },
      400,
    );
  }
  const data = await getAulaGeneral(idUser, kind);
  return c.json({ ok: true, ...data });
});

aulaRoutes.get('/file', async (c) => {
  const { idUser } = c.get('authUser');
  const url = c.req.query('url') || '';
  const file = await downloadAulaFile(idUser, url);
  const safeName = file.filename.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 160) || 'archivo';
  return new Response(new Uint8Array(file.bytes), {
    status: 200,
    headers: {
      'Content-Type': file.contentType,
      'Content-Disposition': `attachment; filename="${safeName}"`,
      'Content-Length': String(file.bytes.byteLength),
      'Cache-Control': 'private, max-age=300',
    },
  });
});

aulaRoutes.post('/file/share-link', async (c) => {
  const { idUser } = c.get('authUser');
  const raw = await c.req.json().catch(() => null);
  const parsed = shareFileLinkSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload inválido para generar enlace.' }, 400);
  }
  const baseUrl =
    (env.RELEASES_PUBLIC_URL || env.MCP_PUBLIC_URL || '').trim().replace(/\/+$/, '') ||
    new URL(c.req.url).origin;
  const links = buildSignedFileLinks({
    baseUrl,
    idUser,
    moodleUrl: parsed.data.url,
    filename: parsed.data.name || '',
    ttlSeconds: Math.round(parsed.data.ttl_hours * 3600),
  });
  if (!links) {
    return c.json(
      { ok: false, error: 'Solo se pueden compartir enlaces de archivos válidos del campus oficial.' },
      400,
    );
  }
  return c.json({
    ok: true,
    name: links.name,
    download_url: links.download_url,
    preview_url: links.preview_url,
    expires_at: links.expires_at,
  });
});

aulaRoutes.post('/autologin', async (c) => {
  const { idUser } = c.get('authUser');
  const body = (await c.req.json().catch(() => ({}))) as { urltogo?: string };
  const conn = await getDecryptedConnection<{
    wstoken: string;
    privatetoken: string;
    moodle_userid: number;
  }>(idUser, 'aula');
  if (!conn?.conexion?.wstoken || !conn.conexion.privatetoken) {
    return c.json({ ok: false, error: 'Falta conexión activa de Aula Virtual con privatetoken.' }, 401);
  }
  const res = await getAulaAutologinUrl({
    moodleUserId: conn.conexion.moodle_userid,
    wstoken: conn.conexion.wstoken,
    privatetoken: conn.conexion.privatetoken,
    urltogo: body?.urltogo,
  });
  return c.json(res, res.ok ? 200 : res.waitSeconds ? 429 : 400);
});

aulaRoutes.post('/session/ping', async (c) => {
  const { idUser } = c.get('authUser');
  const body = (await c.req.json().catch(() => ({}))) as { allowAutoMint?: boolean };
  const res = await pingAulaWebSession(idUser, {
    allowAutoMint: body?.allowAutoMint ?? true,
  });
  return c.json(res, res.ok ? 200 : res.mode === 'lockout' ? 429 : 200);
});

aulaRoutes.get('/cover', async (c) => {
  const title = (c.req.query('title') || '').trim();
  const course = (c.req.query('course') || '').trim();
  if (!title) {
    return c.json({ ok: false, error: 'Parámetro ?title= requerido.' }, 400);
  }
  const cover_image = await resolveTaskCover(title, course || undefined);
  return c.json({ ok: true, cover_image });
});

aulaRoutes.post('/refresh', (c) => {
  const { idUser } = c.get('authUser');
  invalidateAulaCache(idUser);
  return c.json({ ok: true, message: 'Caché de Aula Virtual limpiada.' });
});
