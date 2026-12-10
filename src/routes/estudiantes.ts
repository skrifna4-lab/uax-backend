import { Hono } from 'hono';
import { z } from 'zod';
import { query } from '../lib/db.ts';

const uuidSchema = z.string().uuid();

const createEstudianteSchema = z.object({
  codigo_uac: z.string().trim().min(1).nullable().optional(),
  moodle_user_id: z.string().trim().min(1).nullable().optional(),
  first_name: z.string().trim().min(1),
  last_name: z.string().trim().min(1),
  display_name: z.string().trim().min(1).optional(),
  email: z.string().email().nullable().optional(),
  avatar_url: z.string().url().nullable().optional(),
  voice_id: z.string().trim().min(1).optional().default('kumanta'),
  thinking_style: z.string().trim().min(1).optional().default('analitico'),
  onboarding_done: z.boolean().optional().default(false),
  permissions_granted: z.boolean().optional().default(false),
  profile_done: z.boolean().optional().default(false),
});

const patchEstudianteSchema = createEstudianteSchema.partial();

export const estudiantesRoutes = new Hono();

estudiantesRoutes.get('/', async (c) => {
  const { rows } = await query('SELECT * FROM uax.estudiantes ORDER BY created_at DESC');
  return c.json({ ok: true, count: rows.length, estudiantes: rows });
});

estudiantesRoutes.get('/:id', async (c) => {
  const id = c.req.param('id');
  if (!uuidSchema.safeParse(id).success) {
    return c.json({ ok: false, error: 'ID de estudiante inválido' }, 400);
  }

  const { rows } = await query('SELECT * FROM uax.estudiantes WHERE id = $1', [id]);
  if (rows.length === 0) {
    return c.json({ ok: false, error: 'Estudiante no encontrado' }, 404);
  }

  return c.json({ ok: true, estudiante: rows[0] });
});

estudiantesRoutes.post('/', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = createEstudianteSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload inválido', details: parsed.error.flatten() }, 400);
  }

  const d = parsed.data;
  const displayName = d.display_name || `${d.first_name} ${d.last_name}`.trim();

  if (d.codigo_uac || d.moodle_user_id) {
    const existing = await query<{ id: string }>(
      `SELECT id FROM uax.estudiantes
       WHERE ($1::text IS NOT NULL AND codigo_uac = $1)
          OR ($2::text IS NOT NULL AND moodle_user_id = $2)
       LIMIT 1`,
      [d.codigo_uac ?? null, d.moodle_user_id ?? null],
    );

    if (existing.rows[0]) {
      const { rows } = await query(
        `UPDATE uax.estudiantes
         SET codigo_uac = COALESCE($2, codigo_uac),
             moodle_user_id = COALESCE($3, moodle_user_id),
             first_name = $4,
             last_name = $5,
             display_name = $6,
             email = COALESCE($7, email),
             avatar_url = COALESCE($8, avatar_url),
             voice_id = $9,
             thinking_style = $10,
             onboarding_done = $11,
             permissions_granted = $12,
             profile_done = $13
         WHERE id = $1
         RETURNING *`,
        [
          existing.rows[0].id,
          d.codigo_uac ?? null,
          d.moodle_user_id ?? null,
          d.first_name,
          d.last_name,
          displayName,
          d.email ?? null,
          d.avatar_url ?? null,
          d.voice_id,
          d.thinking_style,
          d.onboarding_done,
          d.permissions_granted,
          d.profile_done,
        ],
      );
      return c.json({ ok: true, updated: true, estudiante: rows[0] }, 200);
    }
  }

  const { rows } = await query(
    `INSERT INTO uax.estudiantes
      (codigo_uac, moodle_user_id, first_name, last_name, display_name, email, avatar_url,
       voice_id, thinking_style, onboarding_done, permissions_granted, profile_done)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     RETURNING *`,
    [
      d.codigo_uac ?? null,
      d.moodle_user_id ?? null,
      d.first_name,
      d.last_name,
      displayName,
      d.email ?? null,
      d.avatar_url ?? null,
      d.voice_id,
      d.thinking_style,
      d.onboarding_done,
      d.permissions_granted,
      d.profile_done,
    ],
  );

  return c.json({ ok: true, created: true, estudiante: rows[0] }, 201);
});

estudiantesRoutes.patch('/:id', async (c) => {
  const id = c.req.param('id');
  if (!uuidSchema.safeParse(id).success) {
    return c.json({ ok: false, error: 'ID de estudiante inválido' }, 400);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = patchEstudianteSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload inválido', details: parsed.error.flatten() }, 400);
  }

  const d = parsed.data;
  const entries = Object.entries(d).filter(([, value]) => value !== undefined);
  if (entries.length === 0) {
    return c.json({ ok: false, error: 'No se enviaron campos para actualizar' }, 400);
  }

  const setClauses = entries.map(([key], idx) => `${key} = $${idx + 2}`);
  const values = entries.map(([, value]) => value);

  const { rows } = await query(
    `UPDATE uax.estudiantes
     SET ${setClauses.join(', ')}
     WHERE id = $1
     RETURNING *`,
    [id, ...values],
  );

  if (rows.length === 0) {
    return c.json({ ok: false, error: 'Estudiante no encontrado' }, 404);
  }

  return c.json({ ok: true, estudiante: rows[0] });
});

estudiantesRoutes.delete('/:id', async (c) => {
  const id = c.req.param('id');
  if (!uuidSchema.safeParse(id).success) {
    return c.json({ ok: false, error: 'ID de estudiante inválido' }, 400);
  }

  const { rows } = await query('DELETE FROM uax.estudiantes WHERE id = $1 RETURNING id', [id]);
  if (rows.length === 0) {
    return c.json({ ok: false, error: 'Estudiante no encontrado' }, 404);
  }

  return c.json({ ok: true, deletedId: rows[0]?.id });
});
