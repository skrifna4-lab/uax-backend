import { Hono } from 'hono';
import { z } from 'zod';
import { type AuthEnv, requireUserAuth } from '../lib/auth-token.ts';
import { getFcmStatus } from '../lib/fcm.ts';
import { query } from '../lib/db.ts';
import { resolveTaskAlertAudio, type TaskAlertKind } from '../lib/voz.ts';
import {
  getTaskMonitorStats,
  listNotificationHistory,
  listUserDevices,
  registerPushDevice,
  scanAndNotifyUserTasks,
  sendPushToUser,
  unregisterPushDevice,
} from '../services/notifications.service.ts';

const registerDeviceSchema = z.object({
  fcmToken: z.string().trim().min(10).max(4096),
  platform: z.enum(['android', 'ios', 'web']).optional().default('android'),
  deviceLabel: z.string().trim().max(120).optional(),
  appVersion: z.string().trim().max(40).optional(),
});

const unregisterDeviceSchema = z
  .object({
    fcmToken: z.string().trim().min(10).optional(),
  })
  .optional()
  .default({});

const testPushSchema = z.object({
  title: z.string().trim().min(1).max(160).optional().default('Tienes una tarea pendiente'),
  body: z.string().trim().min(1).max(400).optional().default('Aviso de prueba con voz UAX'),
  audioUrl: z.string().trim().url().optional(),
  courseName: z.string().trim().min(1).max(200).optional(),
  alertKind: z.enum(['task_new', 'task_due_24h', 'task_due_3h']).optional().default('task_due_24h'),
  route: z.string().trim().optional().default('/tareas'),
});

const scanSchema = z
  .object({
    dryRun: z.boolean().optional().default(false),
    forceRefresh: z.boolean().optional().default(false),
  })
  .optional()
  .default({});

export const notificacionesRoutes = new Hono<AuthEnv>();
notificacionesRoutes.use('*', requireUserAuth);

notificacionesRoutes.post('/register', async (c) => {
  const { idUser } = c.get('authUser');
  const raw = await c.req.json().catch(() => null);
  const parsed = registerDeviceSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload inválido', details: parsed.error.flatten() }, 400);
  }

  const device = await registerPushDevice({
    idUser,
    fcmToken: parsed.data.fcmToken,
    platform: parsed.data.platform,
    deviceLabel: parsed.data.deviceLabel,
    appVersion: parsed.data.appVersion,
  });

  return c.json(
    {
      ok: true,
      device: {
        id: device.id,
        platform: device.platform,
        device_label: device.device_label,
        app_version: device.app_version,
        enabled: device.enabled,
        last_seen_at: device.last_seen_at,
        tokenPrefix: `${device.fcm_token.slice(0, 12)}...`,
      },
    },
    201,
  );
});

notificacionesRoutes.delete('/register', async (c) => {
  const { idUser } = c.get('authUser');
  const raw = await c.req.json().catch(() => ({}));
  const parsed = unregisterDeviceSchema.safeParse(raw);
  const count = await unregisterPushDevice(
    idUser,
    parsed.success ? parsed.data.fcmToken : undefined,
  );
  return c.json({ ok: true, disabledCount: count });
});

notificacionesRoutes.get('/status', async (c) => {
  const { idUser } = c.get('authUser');
  const [devices, history] = await Promise.all([
    listUserDevices(idUser, false),
    listNotificationHistory(idUser, 20),
  ]);

  return c.json({
    ok: true,
    fcm: getFcmStatus(),
    monitor: getTaskMonitorStats(),
    devicesCount: devices.filter((d) => d.enabled).length,
    devices: devices.map((d) => ({
      id: d.id,
      platform: d.platform,
      device_label: d.device_label,
      app_version: d.app_version,
      enabled: d.enabled,
      last_seen_at: d.last_seen_at,
      tokenPrefix: `${d.fcm_token.slice(0, 12)}...`,
    })),
    history,
  });
});

notificacionesRoutes.post('/test', async (c) => {
  const { idUser } = c.get('authUser');
  const raw = await c.req.json().catch(() => ({}));
  const parsed = testPushSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload inválido', details: parsed.error.flatten() }, 400);
  }

  let audioUrl = parsed.data.audioUrl || '';
  let audioUrls: string[] = audioUrl ? [audioUrl] : [];
  let courseKey: string | null = null;
  let courseName = parsed.data.courseName || null;

  if (!audioUrl) {
    const userRes = await query<{ voice_model_id: string }>(
      `SELECT voice_model_id FROM uax.users WHERE id = $1 LIMIT 1`,
      [idUser],
    );
    const voiceId = userRes.rows[0]?.voice_model_id || 'kumanta';

    if (!courseName) {
      const firstCourse = await query<{ nombre_oficial: string }>(
        `SELECT nombre_oficial FROM uax.catalogo_cursos ORDER BY created_at ASC LIMIT 1`,
      );
      courseName = firstCourse.rows[0]?.nombre_oficial || 'Cálculo II';
    }

    const composed = await resolveTaskAlertAudio({
      voiceId,
      alertKind: parsed.data.alertKind as TaskAlertKind,
      courseName,
    });
    audioUrl = composed.audioUrl;
    audioUrls = composed.audioUrls;
    courseKey = composed.cursoKey;
  }

  const result = await sendPushToUser(idUser, {
    tipo: 'manual_test',
    title: parsed.data.title,
    body: parsed.data.body,
    audioUrl,
    audioUrls,
    courseKey,
    courseName,
    route: parsed.data.route,
    urgent: true,
    metadata: { test: true },
  });

  return c.json(
    {
      ...result,
      audioUrl,
      audioUrls,
    },
    result.ok ? 200 : result.reason === 'no_registered_devices' ? 404 : 500,
  );
});

notificacionesRoutes.post('/scan', async (c) => {
  const { idUser } = c.get('authUser');
  const raw = await c.req.json().catch(() => ({}));
  const parsed = scanSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload inválido' }, 400);
  }

  const res = await scanAndNotifyUserTasks(idUser, {
    dryRun: parsed.data.dryRun,
    forceRefresh: parsed.data.forceRefresh,
  });
  return c.json(res);
});
