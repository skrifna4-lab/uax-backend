import { Hono } from 'hono';
import { z } from 'zod';
import { query } from '../lib/db.ts';

const uuidSchema = z.string().uuid();

const cursoItemSchema = z.object({
  external_id: z.string().trim().nullable().optional(),
  code: z.string().trim().min(1),
  name: z.string().trim().min(1),
  professor: z.string().trim().nullable().optional(),
  progress: z.number().int().min(0).max(100).optional().default(0),
  schedule_short: z.string().trim().nullable().optional(),
  theme: z.string().trim().optional().default('blue'),
  credits: z.number().int().min(0).optional().default(4),
  room: z.string().trim().nullable().optional(),
  attendance_pct: z.number().min(0).max(100).optional().default(100),
  absences: z.number().int().min(0).optional().default(0),
  grade_average: z.number().min(0).max(20).nullable().optional(),
  periodo: z.string().trim().nullable().optional(),
  raw_data: z.record(z.unknown()).optional().default({}),
});

const createCursosSchema = z.union([
  cursoItemSchema,
  z.object({ cursos: z.array(cursoItemSchema).min(1) }),
]);

const createTareaSchema = z.object({
  curso_id: z.string().uuid().nullable().optional(),
  external_id: z.string().trim().nullable().optional(),
  kind: z.enum(['tarea', 'informe', 'examen', 'actividad', 'urgente']),
  badge: z.string().trim().nullable().optional(),
  title: z.string().trim().min(1),
  description: z.string().nullable().optional(),
  due_at: z.string().datetime().nullable().optional(),
  due_label: z.string().trim().nullable().optional(),
  modality: z.string().trim().nullable().optional(),
  accent: z.string().trim().optional().default('blue'),
  image_url: z.string().url().nullable().optional(),
  completed: z.boolean().optional().default(false),
  urgent: z.boolean().optional().default(false),
});

const patchTareaSchema = createTareaSchema.partial();

const createApunteSchema = z.object({
  curso_id: z.string().uuid().nullable().optional(),
  title: z.string().trim().nullable().optional(),
  content: z.string().trim().min(1),
  tags: z.array(z.string().trim().min(1)).optional().default([]),
  attachment_url: z.string().url().nullable().optional(),
  attachment_path: z.string().trim().nullable().optional(),
});

export const academicoRoutes = new Hono();

academicoRoutes.get('/cursos', async (c) => {
  const estudianteId = c.req.param('estudianteId');
  if (!uuidSchema.safeParse(estudianteId).success) {
    return c.json({ ok: false, error: 'estudianteId inválido' }, 400);
  }

  const { rows } = await query(
    'SELECT * FROM uax.cursos WHERE estudiante_id = $1 ORDER BY created_at DESC',
    [estudianteId],
  );
  return c.json({ ok: true, count: rows.length, cursos: rows });
});

academicoRoutes.post('/cursos', async (c) => {
  const estudianteId = c.req.param('estudianteId');
  if (!uuidSchema.safeParse(estudianteId).success) {
    return c.json({ ok: false, error: 'estudianteId inválido' }, 400);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = createCursosSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload inválido', details: parsed.error.flatten() }, 400);
  }

  const items = 'cursos' in parsed.data ? parsed.data.cursos : [parsed.data];
  const inserted = [];

  for (const item of items) {
    const { rows } = await query(
      `INSERT INTO uax.cursos
        (estudiante_id, external_id, code, name, professor, progress, schedule_short,
         theme, credits, room, attendance_pct, absences, grade_average, periodo, raw_data)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb)
       RETURNING *`,
      [
        estudianteId,
        item.external_id ?? null,
        item.code,
        item.name,
        item.professor ?? null,
        item.progress,
        item.schedule_short ?? null,
        item.theme,
        item.credits,
        item.room ?? null,
        item.attendance_pct,
        item.absences,
        item.grade_average ?? null,
        item.periodo ?? null,
        JSON.stringify(item.raw_data ?? {}),
      ],
    );
    if (rows[0]) inserted.push(rows[0]);
  }

  return c.json({ ok: true, count: inserted.length, cursos: inserted }, 201);
});

academicoRoutes.get('/tareas', async (c) => {
  const estudianteId = c.req.param('estudianteId');
  if (!uuidSchema.safeParse(estudianteId).success) {
    return c.json({ ok: false, error: 'estudianteId inválido' }, 400);
  }

  const { rows } = await query(
    'SELECT * FROM uax.tareas_actividades WHERE estudiante_id = $1 ORDER BY urgent DESC, due_at ASC NULLS LAST, created_at DESC',
    [estudianteId],
  );
  return c.json({ ok: true, count: rows.length, tareas: rows });
});

academicoRoutes.post('/tareas', async (c) => {
  const estudianteId = c.req.param('estudianteId');
  if (!uuidSchema.safeParse(estudianteId).success) {
    return c.json({ ok: false, error: 'estudianteId inválido' }, 400);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = createTareaSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload inválido', details: parsed.error.flatten() }, 400);
  }

  const d = parsed.data;
  const { rows } = await query(
    `INSERT INTO uax.tareas_actividades
      (estudiante_id, curso_id, external_id, kind, badge, title, description,
       due_at, due_label, modality, accent, image_url, completed, urgent)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     RETURNING *`,
    [
      estudianteId,
      d.curso_id ?? null,
      d.external_id ?? null,
      d.kind,
      d.badge ?? null,
      d.title,
      d.description ?? null,
      d.due_at ?? null,
      d.due_label ?? null,
      d.modality ?? null,
      d.accent,
      d.image_url ?? null,
      d.completed,
      d.urgent,
    ],
  );

  return c.json({ ok: true, tarea: rows[0] }, 201);
});

academicoRoutes.patch('/tareas/:tareaId', async (c) => {
  const estudianteId = c.req.param('estudianteId');
  const tareaId = c.req.param('tareaId');
  if (!uuidSchema.safeParse(estudianteId).success || !uuidSchema.safeParse(tareaId).success) {
    return c.json({ ok: false, error: 'UUID inválido' }, 400);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = patchTareaSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload inválido', details: parsed.error.flatten() }, 400);
  }

  const entries = Object.entries(parsed.data).filter(([, value]) => value !== undefined);
  if (entries.length === 0) {
    return c.json({ ok: false, error: 'No se enviaron campos para actualizar' }, 400);
  }

  const setClauses = entries.map(([key], idx) => `${key} = $${idx + 3}`);
  const values = entries.map(([, value]) => value);

  const { rows } = await query(
    `UPDATE uax.tareas_actividades
     SET ${setClauses.join(', ')}
     WHERE id = $1 AND estudiante_id = $2
     RETURNING *`,
    [tareaId, estudianteId, ...values],
  );

  if (rows.length === 0) {
    return c.json({ ok: false, error: 'Tarea no encontrada' }, 404);
  }

  return c.json({ ok: true, tarea: rows[0] });
});

academicoRoutes.get('/apuntes', async (c) => {
  const estudianteId = c.req.param('estudianteId');
  if (!uuidSchema.safeParse(estudianteId).success) {
    return c.json({ ok: false, error: 'estudianteId inválido' }, 400);
  }

  const { rows } = await query(
    'SELECT * FROM uax.apuntes_portafolio WHERE estudiante_id = $1 ORDER BY created_at DESC',
    [estudianteId],
  );
  return c.json({ ok: true, count: rows.length, apuntes: rows });
});

academicoRoutes.post('/apuntes', async (c) => {
  const estudianteId = c.req.param('estudianteId');
  if (!uuidSchema.safeParse(estudianteId).success) {
    return c.json({ ok: false, error: 'estudianteId inválido' }, 400);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = createApunteSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload inválido', details: parsed.error.flatten() }, 400);
  }

  const d = parsed.data;
  const { rows } = await query(
    `INSERT INTO uax.apuntes_portafolio
      (estudiante_id, curso_id, title, content, tags, attachment_url, attachment_path)
     VALUES ($1, $2, $3, $4, $5::text[], $6, $7)
     RETURNING *`,
    [
      estudianteId,
      d.curso_id ?? null,
      d.title ?? null,
      d.content,
      d.tags,
      d.attachment_url ?? null,
      d.attachment_path ?? null,
    ],
  );

  return c.json({ ok: true, apunte: rows[0] }, 201);
});

academicoRoutes.delete('/apuntes/:apunteId', async (c) => {
  const estudianteId = c.req.param('estudianteId');
  const apunteId = c.req.param('apunteId');
  if (!uuidSchema.safeParse(estudianteId).success || !uuidSchema.safeParse(apunteId).success) {
    return c.json({ ok: false, error: 'UUID inválido' }, 400);
  }

  const { rows } = await query(
    'DELETE FROM uax.apuntes_portafolio WHERE id = $1 AND estudiante_id = $2 RETURNING id',
    [apunteId, estudianteId],
  );

  if (rows.length === 0) {
    return c.json({ ok: false, error: 'Apunte no encontrado' }, 404);
  }

  return c.json({ ok: true, deletedId: rows[0]?.id });
});
