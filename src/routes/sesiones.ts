import { Hono } from 'hono';
import { z } from 'zod';
import { encryptSecret } from '../lib/crypto.ts';
import { query } from '../lib/db.ts';

const uuidSchema = z.string().uuid();
const plataformaSchema = z.enum(['moodle', 'erp']);

const upsertSesionSchema = z.object({
  plataforma: plataformaSchema,
  cookie: z.string().min(1),
  dominio: z.string().trim().optional(),
  lastUrl: z.string().trim().optional(),
  metadata: z.record(z.unknown()).optional().default({}),
  active: z.boolean().optional().default(true),
});

export const sesionesRoutes = new Hono();

sesionesRoutes.get('/', async (c) => {
  const estudianteId = c.req.param('estudianteId');
  if (!uuidSchema.safeParse(estudianteId).success) {
    return c.json({ ok: false, error: 'estudianteId inválido' }, 400);
  }

  const { rows } = await query<{
    id: string;
    plataforma: 'moodle' | 'erp';
    has_cookie: boolean;
    dominio: string | null;
    last_url: string | null;
    metadata: Record<string, unknown>;
    active: boolean;
    captured_at: string;
    updated_at: string;
  }>(
    `SELECT id,
            plataforma,
            (session_cookie_enc IS NOT NULL AND session_cookie_enc <> '') AS has_cookie,
            dominio,
            last_url,
            metadata,
            active,
            captured_at,
            updated_at
     FROM uax.sesiones_plataforma
     WHERE estudiante_id = $1
     ORDER BY plataforma`,
    [estudianteId],
  );

  return c.json({
    ok: true,
    estudianteId,
    sesiones: rows.map((r) => ({
      id: r.id,
      plataforma: r.plataforma,
      hasCookie: r.has_cookie,
      dominio: r.dominio,
      last_url: r.last_url,
      metadata: r.metadata,
      active: r.active,
      captured_at: r.captured_at,
      updated_at: r.updated_at,
    })),
  });
});

sesionesRoutes.post('/', async (c) => {
  const estudianteId = c.req.param('estudianteId');
  if (!uuidSchema.safeParse(estudianteId).success) {
    return c.json({ ok: false, error: 'estudianteId inválido' }, 400);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = upsertSesionSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload inválido', details: parsed.error.flatten() }, 400);
  }

  const exists = await query('SELECT id FROM uax.estudiantes WHERE id = $1', [estudianteId]);
  if (exists.rows.length === 0) {
    return c.json({ ok: false, error: 'Estudiante no encontrado' }, 404);
  }

  const encryptedCookie = encryptSecret(parsed.data.cookie);

  const { rows } = await query<{
    id: string;
    plataforma: string;
    dominio: string | null;
    last_url: string | null;
    metadata: Record<string, unknown>;
    active: boolean;
    captured_at: string;
    updated_at: string;
  }>(
    `INSERT INTO uax.sesiones_plataforma
      (estudiante_id, plataforma, session_cookie_enc, dominio, last_url, metadata, active, captured_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, NOW())
     ON CONFLICT (estudiante_id, plataforma)
     DO UPDATE SET
       session_cookie_enc = EXCLUDED.session_cookie_enc,
       dominio = COALESCE(EXCLUDED.dominio, uax.sesiones_plataforma.dominio),
       last_url = COALESCE(EXCLUDED.last_url, uax.sesiones_plataforma.last_url),
       metadata = EXCLUDED.metadata,
       active = EXCLUDED.active,
       captured_at = NOW()
     RETURNING id, plataforma, dominio, last_url, metadata, active, captured_at, updated_at`,
    [
      estudianteId,
      parsed.data.plataforma,
      encryptedCookie,
      parsed.data.dominio ?? null,
      parsed.data.lastUrl ?? null,
      JSON.stringify(parsed.data.metadata ?? {}),
      parsed.data.active,
    ],
  );

  const saved = rows[0];
  return c.json(
    {
      ok: true,
      sesion: saved
        ? {
            ...saved,
            hasCookie: true,
          }
        : null,
    },
    201,
  );
});

sesionesRoutes.delete('/:plataforma', async (c) => {
  const estudianteId = c.req.param('estudianteId');
  const plataforma = c.req.param('plataforma');

  if (!uuidSchema.safeParse(estudianteId).success) {
    return c.json({ ok: false, error: 'estudianteId inválido' }, 400);
  }
  if (!plataformaSchema.safeParse(plataforma).success) {
    return c.json({ ok: false, error: 'plataforma debe ser moodle o erp' }, 400);
  }

  const { rows } = await query(
    `DELETE FROM uax.sesiones_plataforma
     WHERE estudiante_id = $1 AND plataforma = $2
     RETURNING id, plataforma`,
    [estudianteId, plataforma],
  );

  if (rows.length === 0) {
    return c.json({ ok: false, error: 'Sesión no encontrada' }, 404);
  }

  return c.json({ ok: true, deleted: rows[0] });
});
