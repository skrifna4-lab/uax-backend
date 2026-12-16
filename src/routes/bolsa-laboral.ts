import { Hono } from 'hono';
import { type AuthEnv, requireUserAuth } from '../lib/auth-token.ts';
import { getBolsaLaboralDetail, listBolsaLaboral } from '../services/bolsa-laboral.service.ts';

export const bolsaLaboralRoutes = new Hono<AuthEnv>();

bolsaLaboralRoutes.use('*', requireUserAuth);

bolsaLaboralRoutes.get('/', async (c) => {
  const { idUser } = c.get('authUser');
  const page = Number(c.req.query('page') || '1') || 1;
  const limit = Number(c.req.query('limit') || '6') || 6;
  const search = c.req.query('search') || '';
  const career = c.req.query('career') || '';
  const refresh = c.req.query('refresh') === '1';

  const data = await listBolsaLaboral(idUser, {
    page,
    limit,
    search,
    career,
    refresh,
  });

  return c.json({ ok: true, ...data });
});

bolsaLaboralRoutes.get('/detalle/:slug', async (c) => {
  const slug = c.req.param('slug');
  try {
    const job = await getBolsaLaboralDetail(slug);
    return c.json({ ok: true, job });
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : 'Convocatoria no disponible' },
      400,
    );
  }
});
