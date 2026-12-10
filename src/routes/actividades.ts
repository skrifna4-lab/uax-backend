import { Hono } from 'hono';
import { z } from 'zod';
import { type AuthEnv, requireUserAuth } from '../lib/auth-token.ts';
import { globalCache } from '../lib/cache.ts';
import { query } from '../lib/db.ts';

const KIND_VALUES = ['actividad', 'apunte', 'recordatorio'] as const;

const createActivitySchema = z.object({
  client_id: z.string().trim().min(1).max(120).optional(),
  course_id: z.string().trim().max(80).nullable().optional(),
  course_name: z.string().trim().max(200).nullable().optional(),
  kind: z.enum(KIND_VALUES).optional().default('actividad'),
  title: z.string().trim().min(1).max(300),
  description: z.string().max(4000).optional().default(''),
  due_label: z.string().trim().max(120).optional().default(''),
  time_range: z.string().trim().max(120).optional().default(''),
  modality: z.string().trim().max(80).optional().default('Personal'),
  accent: z.enum(['blue', 'purple']).optional().default('blue'),
  completed: z.boolean().optional().default(false),
});

const patchActivitySchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  description: z.string().max(4000).optional(),
  due_label: z.string().trim().max(120).optional(),
  time_range: z.string().trim().max(120).optional(),
  modality: z.string().trim().max(80).optional(),
  accent: z.enum(['blue', 'purple']).optional(),
  completed: z.boolean().optional(),
});

export interface UserActivityRow {
  id: string;
  id_user: string;
  client_id: string | null;
  course_id: string | null;
  course_name: string | null;
  kind: string;
  title: string;
  description: string;
  due_label: string;
  time_range: string;
  modality: string;
  accent: string;
  completed: boolean;
  created_at: string;
  updated_at: string;
}

export const actividadesRoutes = new Hono<AuthEnv>();

actividadesRoutes.use('*', requireUserAuth);

actividadesRoutes.get('/', async (c) => {
  const { idUser } = c.get('authUser');
  const kind = (c.req.query('kind') || '').trim();
  const refresh = c.req.query('refresh') === '1';

  if (kind && !KIND_VALUES.includes(kind as (typeof KIND_VALUES)[number])) {
    return c.json({ ok: false, error: 'Parámetro ?kind= inválido.' }, 400);
  }

  const cacheKey = `act:list:${idUser}:${kind || 'all'}`;
  const { value: rows, cacheHit } = await globalCache.getOrFetch(
    cacheKey,
    2 * 60 * 1000,
    async () => {
      const res = kind
        ? await query<UserActivityRow>(
            `SELECT id, id_user, client_id, course_id, course_name, kind, title, description,
                    due_label, time_range, modality, accent, completed,
                    created_at::text AS created_at, updated_at::text AS updated_at
             FROM uax.user_activities
             WHERE id_user = $1 AND kind = $2
             ORDER BY completed ASC, updated_at DESC
             LIMIT 200`,
            [idUser, kind],
          )
        : await query<UserActivityRow>(
            `SELECT id, id_user, client_id, course_id, course_name, kind, title, description,
                    due_label, time_range, modality, accent, completed,
                    created_at::text AS created_at, updated_at::text AS updated_at
             FROM uax.user_activities
             WHERE id_user = $1
             ORDER BY completed ASC, updated_at DESC
             LIMIT 200`,
            [idUser],
          );
      return res.rows;
    },
    { forceRefresh: refresh, staleWhileRevalidateMs: 10 * 60 * 1000 },
  );

  return c.json({
    ok: true,
    cacheHit,
    count: rows.length,
    actividades: rows,
  });
});

actividadesRoutes.post('/', async (c) => {
  const { idUser } = c.get('authUser');
  const body = await c.req.json().catch(() => null);
  const parsed = createActivitySchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload inválido', details: parsed.error.flatten() }, 400);
  }

  const d = parsed.data;

  if (d.client_id) {
    const { rows } = await query<UserActivityRow>(
      `INSERT INTO uax.user_activities
         (id_user, client_id, course_id, course_name, kind, title, description,
          due_label, time_range, modality, accent, completed)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (id_user, client_id) WHERE client_id IS NOT NULL
       DO UPDATE SET
         course_id = COALESCE(EXCLUDED.course_id, uax.user_activities.course_id),
         course_name = COALESCE(EXCLUDED.course_name, uax.user_activities.course_name),
         kind = EXCLUDED.kind,
         title = EXCLUDED.title,
         description = EXCLUDED.description,
         due_label = EXCLUDED.due_label,
         time_range = EXCLUDED.time_range,
         modality = EXCLUDED.modality,
         accent = EXCLUDED.accent,
         completed = EXCLUDED.completed,
         updated_at = NOW()
       RETURNING id, id_user, client_id, course_id, course_name, kind, title, description,
                 due_label, time_range, modality, accent, completed,
                 created_at::text AS created_at, updated_at::text AS updated_at`,
      [
        idUser,
        d.client_id,
        d.course_id ?? null,
        d.course_name ?? null,
        d.kind,
        d.title,
        d.description,
        d.due_label,
        d.time_range,
        d.modality,
        d.accent,
        d.completed,
      ],
    );
    globalCache.invalidatePrefix(`act:list:${idUser}:`);
    return c.json({ ok: true, actividad: rows[0] }, 201);
  }

  const { rows } = await query<UserActivityRow>(
    `INSERT INTO uax.user_activities
       (id_user, client_id, course_id, course_name, kind, title, description,
        due_label, time_range, modality, accent, completed)
     VALUES ($1, NULL, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     RETURNING id, id_user, client_id, course_id, course_name, kind, title, description,
               due_label, time_range, modality, accent, completed,
               created_at::text AS created_at, updated_at::text AS updated_at`,
    [
      idUser,
      d.course_id ?? null,
      d.course_name ?? null,
      d.kind,
      d.title,
      d.description,
      d.due_label,
      d.time_range,
      d.modality,
      d.accent,
      d.completed,
    ],
  );

  globalCache.invalidatePrefix(`act:list:${idUser}:`);
  return c.json({ ok: true, actividad: rows[0] }, 201);
});

actividadesRoutes.patch('/:id', async (c) => {
  const { idUser } = c.get('authUser');
  const id = c.req.param('id');
  if (!z.string().uuid().safeParse(id).success) {
    return c.json({ ok: false, error: 'ID de actividad inválido.' }, 400);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = patchActivitySchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload inválido', details: parsed.error.flatten() }, 400);
  }

  const d = parsed.data;
  const { rows } = await query<UserActivityRow>(
    `UPDATE uax.user_activities
     SET
       title = COALESCE($3, title),
       description = COALESCE($4, description),
       due_label = COALESCE($5, due_label),
       time_range = COALESCE($6, time_range),
       modality = COALESCE($7, modality),
       accent = COALESCE($8, accent),
       completed = COALESCE($9, completed),
       updated_at = NOW()
     WHERE id = $1 AND id_user = $2
     RETURNING id, id_user, client_id, course_id, course_name, kind, title, description,
               due_label, time_range, modality, accent, completed,
               created_at::text AS created_at, updated_at::text AS updated_at`,
    [
      id,
      idUser,
      d.title ?? null,
      d.description ?? null,
      d.due_label ?? null,
      d.time_range ?? null,
      d.modality ?? null,
      d.accent ?? null,
      typeof d.completed === 'boolean' ? d.completed : null,
    ],
  );

  if (!rows[0]) {
    return c.json({ ok: false, error: 'Actividad no encontrada.' }, 404);
  }

  globalCache.invalidatePrefix(`act:list:${idUser}:`);
  return c.json({ ok: true, actividad: rows[0] });
});

actividadesRoutes.delete('/:id', async (c) => {
  const { idUser } = c.get('authUser');
  const id = c.req.param('id');
  if (!z.string().uuid().safeParse(id).success) {
    return c.json({ ok: false, error: 'ID de actividad inválido.' }, 400);
  }

  const { rowCount } = await query(
    `DELETE FROM uax.user_activities WHERE id = $1 AND id_user = $2`,
    [id, idUser],
  );

  if (!rowCount) {
    return c.json({ ok: false, error: 'Actividad no encontrada.' }, 404);
  }

  globalCache.invalidatePrefix(`act:list:${idUser}:`);
  return c.json({ ok: true, deleted: true });
});
