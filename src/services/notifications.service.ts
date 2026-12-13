import { randomUUID } from 'node:crypto';
import { env } from '../config/env.ts';
import { query } from '../lib/db.ts';
import { getFcmStatus, sendFcmDataPush } from '../lib/fcm.ts';
import { mapConcurrent } from '../lib/http-pool.ts';
import { resolveTaskAlertAudio, type TaskAlertKind } from '../lib/voz.ts';
import { scanAulaRadar } from './aula.service.ts';

export interface PushDeviceRow {
  id: string;
  id_user: string;
  fcm_token: string;
  platform: string;
  device_label: string | null;
  app_version: string | null;
  enabled: boolean;
  last_seen_at: string;
  created_at: string;
  updated_at: string;
}

export interface SentNotificationRow {
  id: string;
  id_user: string;
  dedupe_key: string;
  tipo: string;
  course_id: number | null;
  course_key: string | null;
  course_name: string | null;
  cmid: number | null;
  title: string;
  body: string;
  audio_url: string | null;
  status: string;
  fcm_message_id: string | null;
  error_message: string | null;
  metadata: Record<string, unknown>;
  sent_at: string;
}

export interface SendPushInput {
  tipo: string;
  title: string;
  body: string;
  audioUrl?: string;
  audioUrls?: string[];
  dedupeKey?: string;
  courseId?: number | null;
  courseKey?: string | null;
  courseName?: string | null;
  cmid?: number | null;
  route?: string;
  urgent?: boolean;
  metadata?: Record<string, unknown>;
}

let monitorTimer: ReturnType<typeof setInterval> | null = null;
let monitorStartupTimer: ReturnType<typeof setTimeout> | null = null;
let monitorRunningCycle = false;
let lastMonitorRunAt: string | null = null;
let lastMonitorStats = {
  usersChecked: 0,
  notified: 0,
  skippedAlreadySent: 0,
  noPendingTasks: 0,
  errors: 0,
};

export async function registerPushDevice(input: {
  idUser: string;
  fcmToken: string;
  platform?: string;
  deviceLabel?: string | null;
  appVersion?: string | null;
}): Promise<PushDeviceRow> {
  const token = input.fcmToken.trim();
  const platform = (input.platform || 'android').trim().toLowerCase() || 'android';
  const label = input.deviceLabel?.trim() || null;
  const appVersion = input.appVersion?.trim() || null;

  const { rows } = await query<PushDeviceRow>(
    `INSERT INTO uax.push_devices (id_user, fcm_token, platform, device_label, app_version, enabled, last_seen_at)
     VALUES ($1, $2, $3, $4, $5, TRUE, NOW())
     ON CONFLICT (fcm_token)
     DO UPDATE SET
       id_user = EXCLUDED.id_user,
       platform = EXCLUDED.platform,
       device_label = COALESCE(EXCLUDED.device_label, uax.push_devices.device_label),
       app_version = COALESCE(EXCLUDED.app_version, uax.push_devices.app_version),
       enabled = TRUE,
       last_seen_at = NOW(),
       updated_at = NOW()
     RETURNING id, id_user, fcm_token, platform, device_label, app_version, enabled, last_seen_at, created_at, updated_at`,
    [input.idUser, token, platform, label, appVersion],
  );
  return rows[0]!;
}

export async function unregisterPushDevice(idUser: string, fcmToken?: string): Promise<number> {
  if (fcmToken?.trim()) {
    const res = await query(
      `UPDATE uax.push_devices
       SET enabled = FALSE, updated_at = NOW()
       WHERE id_user = $1 AND fcm_token = $2`,
      [idUser, fcmToken.trim()],
    );
    return res.rowCount ?? 0;
  }
  const res = await query(
    `UPDATE uax.push_devices
     SET enabled = FALSE, updated_at = NOW()
     WHERE id_user = $1`,
    [idUser],
  );
  return res.rowCount ?? 0;
}

export async function listUserDevices(idUser: string, onlyEnabled = false): Promise<PushDeviceRow[]> {
  const { rows } = await query<PushDeviceRow>(
    `SELECT id, id_user, fcm_token, platform, device_label, app_version, enabled, last_seen_at, created_at, updated_at
     FROM uax.push_devices
     WHERE id_user = $1 ${onlyEnabled ? 'AND enabled = TRUE' : ''}
     ORDER BY last_seen_at DESC, created_at DESC`,
    [idUser],
  );
  return rows;
}

export async function listNotificationHistory(idUser: string, limit = 20): Promise<SentNotificationRow[]> {
  const safeLimit = Math.max(1, Math.min(Math.trunc(limit), 100));
  const { rows } = await query<SentNotificationRow>(
    `SELECT id, id_user, dedupe_key, tipo, course_id, course_key, course_name, cmid,
            title, body, audio_url, status, fcm_message_id, error_message, metadata, sent_at
     FROM uax.notificaciones_enviadas
     WHERE id_user = $1
     ORDER BY sent_at DESC
     LIMIT $2`,
    [idUser, safeLimit],
  );
  return rows;
}

export async function hasSentDedupeKey(idUser: string, dedupeKey: string): Promise<boolean> {
  const { rows } = await query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM uax.notificaciones_enviadas
       WHERE id_user = $1 AND dedupe_key = $2
     ) AS exists`,
    [idUser, dedupeKey],
  );
  return Boolean(rows[0]?.exists);
}

export async function sendPushToUser(idUser: string, input: SendPushInput) {
  if (input.dedupeKey) {
    const already = await hasSentDedupeKey(idUser, input.dedupeKey);
    if (already) {
      return {
        ok: true,
        skipped: true,
        reason: 'dedupe_already_sent',
        devicesTotal: 0,
        sentCount: 0,
        results: [] as Array<Record<string, unknown>>,
      };
    }
  }

  const devices = await listUserDevices(idUser, true);
  if (devices.length === 0) {
    return {
      ok: false,
      skipped: false,
      reason: 'no_registered_devices',
      devicesTotal: 0,
      sentCount: 0,
      results: [] as Array<Record<string, unknown>>,
    };
  }

  let voicePushEnabled = true;
  try {
    const prefRes = await query<{ voice_notifications_enabled?: boolean }>(
      `SELECT voice_notifications_enabled FROM uax.users WHERE id = $1 LIMIT 1`,
      [idUser],
    );
    if (prefRes.rows[0]?.voice_notifications_enabled === false) {
      voicePushEnabled = false;
    }
  } catch {
    voicePushEnabled = true;
  }

  const effectiveAudioUrl = voicePushEnabled ? input.audioUrl || '' : '';
  const effectiveAudioUrls = voicePushEnabled
    ? input.audioUrls?.length
      ? input.audioUrls
      : input.audioUrl
        ? [input.audioUrl]
        : []
    : [];

  const eventId = randomUUID();
  const dataPayload: Record<string, string> = {
    eventId,
    tipo: input.tipo,
    title: input.title,
    body: input.body,
    audioUrl: effectiveAudioUrl,
    audioUrls: JSON.stringify(effectiveAudioUrls),
    voiceEnabled: voicePushEnabled ? 'true' : 'false',
    courseId: input.courseId ? String(input.courseId) : '',
    courseKey: input.courseKey || '',
    courseName: input.courseName || '',
    cmid: input.cmid ? String(input.cmid) : '',
    route: input.route || '/tareas',
    urgent: input.urgent === false ? 'false' : 'true',
  };

  let sentCount = 0;
  let firstMessageId: string | null = null;
  let lastError: string | null = null;
  const results: Array<Record<string, unknown>> = [];

  for (const dev of devices) {
    const res = await sendFcmDataPush(dev.fcm_token, dataPayload);
    if (res.ok) {
      sentCount++;
      if (!firstMessageId && res.messageId) firstMessageId = res.messageId;
    } else {
      lastError = res.error || res.errorCode || 'Error FCM';
      if (res.isUnregistered) {
        await query(
          `UPDATE uax.push_devices SET enabled = FALSE, updated_at = NOW() WHERE id = $1`,
          [dev.id],
        ).catch(() => {});
      }
    }
    results.push({
      deviceId: dev.id,
      platform: dev.platform,
      tokenPrefix: `${dev.fcm_token.slice(0, 10)}...`,
      ok: res.ok,
      messageId: res.messageId ?? null,
      errorCode: res.errorCode ?? null,
      error: res.error ?? null,
      deactivated: Boolean(res.isUnregistered),
    });
  }

  // Registrar en historial (si es notificación automática con dedupeKey, solo fijar clave si al menos 1 push salió o todos fallaron por token muerto)
  const effectiveDedupe = input.dedupeKey || `manual:${eventId}`;
  const allUnregistered = sentCount === 0 && results.every((r) => r.deactivated === true);
  if (sentCount > 0 || !input.dedupeKey || allUnregistered) {
    await query(
      `INSERT INTO uax.notificaciones_enviadas
        (id_user, dedupe_key, tipo, course_id, course_key, course_name, cmid, title, body, audio_url, status, fcm_message_id, error_message, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb)
       ON CONFLICT (id_user, dedupe_key) DO NOTHING`,
      [
        idUser,
        effectiveDedupe,
        input.tipo,
        input.courseId ?? null,
        input.courseKey ?? null,
        input.courseName ?? null,
        input.cmid ?? null,
        input.title,
        input.body,
        input.audioUrl ?? null,
        sentCount > 0 ? 'sent' : 'error',
        firstMessageId,
        sentCount > 0 ? null : lastError,
        JSON.stringify({
          ...(input.metadata || {}),
          eventId,
          devicesTotal: devices.length,
          sentCount,
        }),
      ],
    ).catch(() => {});
  }

  return {
    ok: sentCount > 0,
    skipped: false,
    eventId,
    devicesTotal: devices.length,
    sentCount,
    firstMessageId,
    results,
  };
}

function classifyTaskAlert(remainingSeconds: number | null, cmid: number): {
  alertKind: TaskAlertKind;
  dedupeKey: string;
  title: string;
  urgent: boolean;
} {
  if (remainingSeconds !== null && remainingSeconds > 0 && remainingSeconds <= 3 * 3600) {
    return {
      alertKind: 'task_due_3h',
      dedupeKey: `task:due_3h:${cmid}`,
      title: 'Tarea por vencer muy pronto',
      urgent: true,
    };
  }
  if (remainingSeconds !== null && remainingSeconds > 0 && remainingSeconds <= 24 * 3600) {
    return {
      alertKind: 'task_due_24h',
      dedupeKey: `task:due_24h:${cmid}`,
      title: 'Tienes una tarea pendiente',
      urgent: true,
    };
  }
  return {
    alertKind: 'task_new',
    dedupeKey: `task:new:${cmid}`,
    title: 'Se habilitó una tarea',
    urgent: false,
  };
}

export async function scanAndNotifyUserTasks(
  idUser: string,
  options?: { dryRun?: boolean; forceRefresh?: boolean },
) {
  const dryRun = options?.dryRun === true;
  const userRes = await query<{ voice_model_id: string; voice_notifications_enabled?: boolean }>(
    `SELECT voice_model_id, COALESCE(voice_notifications_enabled, TRUE) AS voice_notifications_enabled
     FROM uax.users WHERE id = $1 LIMIT 1`,
    [idUser],
  );
  const voiceId = userRes.rows[0]?.voice_model_id || 'kumanta';
  const voicePushEnabled = userRes.rows[0]?.voice_notifications_enabled !== false;

  const radar = await scanAulaRadar(idUser, { forceRefresh: options?.forceRefresh });
  const pendingItems = (radar.items || []).filter(
    (item) =>
      (item.state === 'ready' || item.state === 'draft') &&
      (!('can_submit' in item) || Boolean(item.can_submit)),
  );

  if (pendingItems.length === 0) {
    return {
      ok: true,
      dryRun,
      voiceId,
      pendingCount: 0,
      unnotifiedCount: 0,
      notified: false,
      reason: 'no_pending_tasks',
    };
  }

  const candidates = pendingItems.map((item) => {
    const cls = classifyTaskAlert(item.remaining_seconds ?? null, item.activity_id);
    return { item, ...cls };
  });

  const existingKeysRes = await query<{ dedupe_key: string }>(
    `SELECT dedupe_key
     FROM uax.notificaciones_enviadas
     WHERE id_user = $1 AND dedupe_key = ANY($2::text[])`,
    [idUser, candidates.map((c) => c.dedupeKey)],
  );
  const alreadySentSet = new Set(existingKeysRes.rows.map((r) => r.dedupe_key));
  const unnotified = candidates.filter((c) => !alreadySentSet.has(c.dedupeKey));

  if (unnotified.length === 0) {
    return {
      ok: true,
      dryRun,
      voiceId,
      pendingCount: pendingItems.length,
      unnotifiedCount: 0,
      notified: false,
      reason: 'all_milestones_already_notified',
    };
  }

  // Priorizar siempre la más urgente / próxima a vencer (1 solo aviso de audio por ciclo para no saturar)
  unnotified.sort((a, b) => {
    const da = a.item.due_timestamp || 9e12;
    const db = b.item.due_timestamp || 9e12;
    return da - db;
  });

  const chosen = unnotified[0]!;
  const chosenRec = chosen.item as Record<string, any>;
  const due12hVal = String(chosenRec.due_12h || chosen.item.due || '');
  const dueText = due12hVal || 'Disponible para subir';
  const body = `${chosen.item.course} · ${dueText.startsWith('Entrega') ? dueText : `Entrega: ${dueText}`}`;

  const audio = voicePushEnabled
    ? await resolveTaskAlertAudio({
        voiceId,
        alertKind: chosen.alertKind,
        courseName: chosen.item.course,
        moodleCourseId: String(chosen.item.course_id),
      })
    : {
        voiceId: 'none',
        audioUrl: undefined as string | undefined,
        audioUrls: [] as string[],
        cursoKey: '',
        hasCourseAudio: false,
        cached: false,
      };

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      voiceId: audio.voiceId,
      pendingCount: pendingItems.length,
      unnotifiedCount: unnotified.length,
      notified: false,
      selectedTask: {
        courseId: chosen.item.course_id,
        course: chosen.item.course,
        cmid: chosen.item.activity_id,
        due12h: due12hVal,
        alertKind: chosen.alertKind,
        dedupeKey: chosen.dedupeKey,
        title: chosen.title,
        body,
      },
      audio,
    };
  }

  const pushRes = await sendPushToUser(idUser, {
    tipo: chosen.alertKind,
    title: chosen.title,
    body,
    audioUrl: audio.audioUrl,
    audioUrls: audio.audioUrls,
    dedupeKey: chosen.dedupeKey,
    courseId: chosen.item.course_id,
    courseKey: audio.cursoKey,
    courseName: chosen.item.course,
    cmid: chosen.item.activity_id,
    route: `/actividad?courseId=${chosen.item.course_id}&id=${chosen.item.activity_id}`,
    urgent: chosen.urgent,
    metadata: {
      due_12h: due12hVal,
      hasCourseAudio: audio.hasCourseAudio,
      audioCached: audio.cached,
    },
  });

  return {
    ok: pushRes.ok,
    dryRun: false,
    voiceId: audio.voiceId,
    pendingCount: pendingItems.length,
    unnotifiedCount: unnotified.length,
    notified: pushRes.sentCount > 0,
    push: pushRes,
    selectedTask: {
      courseId: chosen.item.course_id,
      course: chosen.item.course,
      cmid: chosen.item.activity_id,
      alertKind: chosen.alertKind,
      dedupeKey: chosen.dedupeKey,
    },
    audio,
  };
}

export async function runTaskMonitorCycle(): Promise<typeof lastMonitorStats> {
  if (monitorRunningCycle) return lastMonitorStats;
  monitorRunningCycle = true;

  try {
    const fcm = getFcmStatus();
    if (!fcm.configured) {
      return lastMonitorStats;
    }

    const { rows } = await query<{ id_user: string }>(
      `SELECT DISTINCT pd.id_user
       FROM uax.push_devices pd
       JOIN uax.plataforma_conexiones pc
         ON pc.id_user = pd.id_user
        AND pc.plataforma = 'aula'
        AND pc.estado = 'activo'
       WHERE pd.enabled = TRUE`,
    );

    let notified = 0;
    let skippedAlreadySent = 0;
    let noPendingTasks = 0;
    let errors = 0;

    await mapConcurrent(rows, 3, async ({ id_user }) => {
      try {
        const res = await scanAndNotifyUserTasks(id_user);
        if (res.notified) notified++;
        else if (res.reason === 'all_milestones_already_notified') skippedAlreadySent++;
        else if (res.reason === 'no_pending_tasks') noPendingTasks++;
      } catch (err) {
        errors++;
        console.warn(
          `[task-monitor] Error escaneando usuario ${id_user}:`,
          err instanceof Error ? err.message : String(err),
        );
      }
    });

    lastMonitorRunAt = new Date().toISOString();
    lastMonitorStats = {
      usersChecked: rows.length,
      notified,
      skippedAlreadySent,
      noPendingTasks,
      errors,
    };
    return lastMonitorStats;
  } finally {
    monitorRunningCycle = false;
  }
}

export function startTaskMonitorScheduler(): void {
  if (!env.TASK_MONITOR_ENABLED || monitorTimer) return;
  monitorTimer = setInterval(() => {
    void runTaskMonitorCycle().catch((err) => {
      console.warn('[task-monitor]', err instanceof Error ? err.message : String(err));
    });
  }, env.TASK_MONITOR_INTERVAL_MS);

  monitorStartupTimer = setTimeout(() => {
    void runTaskMonitorCycle().catch(() => {});
  }, 45_000);

  if (typeof monitorTimer.unref === 'function') monitorTimer.unref();
  if (typeof monitorStartupTimer.unref === 'function') monitorStartupTimer.unref();
}

export function stopTaskMonitorScheduler(): void {
  if (monitorTimer) {
    clearInterval(monitorTimer);
    monitorTimer = null;
  }
  if (monitorStartupTimer) {
    clearTimeout(monitorStartupTimer);
    monitorStartupTimer = null;
  }
}

export function getTaskMonitorStats() {
  return {
    enabled: env.TASK_MONITOR_ENABLED,
    running: monitorTimer !== null,
    intervalMs: env.TASK_MONITOR_INTERVAL_MS,
    lastRunAt: lastMonitorRunAt,
    lastRunStats: lastMonitorStats,
    fcm: getFcmStatus(),
  };
}
