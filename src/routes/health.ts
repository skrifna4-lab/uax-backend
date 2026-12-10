import { Hono } from 'hono';
import { env } from '../config/env.ts';
import { globalCache } from '../lib/cache.ts';
import { checkDbHealth } from '../lib/db.ts';
import { getFcmStatus } from '../lib/fcm.ts';
import { optimizerStats } from '../lib/optimizer.ts';
import { DEFAULT_BUCKET, listBuckets } from '../lib/storage.ts';
import { getKeepAliveStats } from '../services/keepalive.service.ts';
import { getTaskMonitorStats } from '../services/notifications.service.ts';

export async function buildHealthPayload() {
  const db = await checkDbHealth();

  let storage: {
    ok: boolean;
    defaultBucket: string;
    bucketExists: boolean;
    bucketsCount: number;
    error?: string;
  };

  try {
    const buckets = await listBuckets();
    const bucketExists = buckets.some((b) => b.id === DEFAULT_BUCKET || b.name === DEFAULT_BUCKET);
    storage = {
      ok: bucketExists,
      defaultBucket: DEFAULT_BUCKET,
      bucketExists,
      bucketsCount: buckets.length,
    };
  } catch (err) {
    storage = {
      ok: false,
      defaultBucket: DEFAULT_BUCKET,
      bucketExists: false,
      bucketsCount: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const ok = db.ok && storage.ok;
  return {
    ok,
    service: 'uax-backend',
    schema: env.DB_SCHEMA,
    bucket: env.SUPABASE_STORAGE_BUCKET,
    timestamp: new Date().toISOString(),
    db,
    storage,
    keepAlive: getKeepAliveStats(),
    fcm: getFcmStatus(),
    notifications: getTaskMonitorStats(),
    cache: globalCache.stats(),
    optimizer: optimizerStats.snapshot(),
  };
}

export const healthRoutes = new Hono();

healthRoutes.get('/', async (c) => {
  const payload = await buildHealthPayload();
  return c.json(payload, payload.ok ? 200 : 503);
});
