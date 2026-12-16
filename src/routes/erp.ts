import { Hono } from 'hono';
import { z } from 'zod';
import { type AuthEnv, requireUserAuth } from '../lib/auth-token.ts';
import {
  ERP_REPORTS,
  ERPError,
  type ErpReportKind,
  fetchCompleteErp,
  fetchErpReport,
  getErpProfilePublic,
  getSurveyWorkroomQuestions,
  invalidateErpCache,
  listErpSurveys,
  openSurveyWorkroom,
  submitSurveyWorkroom,
} from '../services/erp.service.ts';

const enviarEncuestaSchema = z.object({
  respuestas: z.array(
    z.object({
      idOpt: z.union([z.string(), z.number()]),
      value: z.union([z.string(), z.number()]),
      comm: z.string().optional().default(''),
    }),
  ),
});

export const erpRoutes = new Hono<AuthEnv>();

erpRoutes.use('*', requireUserAuth);

erpRoutes.onError((err, c) => {
  if (err instanceof ERPError) {
    return c.json({ ok: false, code: err.code || 'ERP_ERROR', error: err.message }, err.status as 400);
  }
  console.error('[erp-route:error]', err);
  return c.json(
    { ok: false, error: err instanceof Error ? err.message : 'Error interno ERP' },
    500,
  );
});

erpRoutes.get('/profile', async (c) => {
  const { idUser } = c.get('authUser');
  const refresh = c.req.query('refresh') === '1';
  const profile = await getErpProfilePublic(idUser, refresh);
  return c.json({ ok: true, ...profile });
});

erpRoutes.get('/report', async (c) => {
  const { idUser } = c.get('authUser');
  const kind = (c.req.query('kind') || '').trim() as ErpReportKind;
  if (!(kind in ERP_REPORTS)) {
    return c.json(
      {
        ok: false,
        error: `Parámetro ?kind= inválido. Disponibles: ${Object.keys(ERP_REPORTS).join(', ')}`,
      },
      400,
    );
  }
  const semester = c.req.query('semester')?.trim();
  const refresh = c.req.query('refresh') === '1';
  const report = await fetchErpReport(idUser, kind, semester, refresh);
  return c.json({ ok: true, ...report });
});

erpRoutes.get('/complete', async (c) => {
  const { idUser } = c.get('authUser');
  const semester = c.req.query('semester')?.trim();
  const refresh = c.req.query('refresh') === '1';
  const kindsParam = c.req.query('kinds')?.trim();
  const kinds = kindsParam
    ? (kindsParam
        .split(',')
        .map((k) => k.trim())
        .filter((k) => k in ERP_REPORTS) as ErpReportKind[])
    : undefined;

  const data = await fetchCompleteErp(idUser, semester, { kinds, forceRefresh: refresh });
  return c.json({ ok: true, ...data });
});

erpRoutes.get('/schedule', async (c) => {
  const { idUser } = c.get('authUser');
  const report = await fetchErpReport(
    idUser,
    'schedule',
    c.req.query('semester')?.trim(),
    c.req.query('refresh') === '1',
  );
  return c.json({ ok: true, ...report });
});

erpRoutes.get('/grades', async (c) => {
  const { idUser } = c.get('authUser');
  const report = await fetchErpReport(
    idUser,
    'grades',
    c.req.query('semester')?.trim(),
    c.req.query('refresh') === '1',
  );
  return c.json({ ok: true, ...report });
});

erpRoutes.get('/attendance', async (c) => {
  const { idUser } = c.get('authUser');
  const report = await fetchErpReport(
    idUser,
    'attendance',
    c.req.query('semester')?.trim(),
    c.req.query('refresh') === '1',
  );
  return c.json({ ok: true, ...report });
});

erpRoutes.get('/study-plan', async (c) => {
  const { idUser } = c.get('authUser');
  const report = await fetchErpReport(
    idUser,
    'study_plan',
    c.req.query('semester')?.trim(),
    c.req.query('refresh') === '1',
  );
  return c.json({ ok: true, ...report });
});

erpRoutes.get('/encuestas', async (c) => {
  const { idUser } = c.get('authUser');
  const data = await listErpSurveys(idUser);
  return c.json({ ok: true, ...data });
});

erpRoutes.post('/encuestas/:nro/sala', async (c) => {
  const { idUser } = c.get('authUser');
  const nro = c.req.param('nro');
  const room = await openSurveyWorkroom(idUser, nro);
  return c.json({ ok: true, ...room });
});

erpRoutes.get('/encuestas/sala/:salaId', async (c) => {
  const { idUser } = c.get('authUser');
  const salaId = c.req.param('salaId');
  const version = (c.req.query('version') || '').trim();
  if (!['1', '2', '3'].includes(version)) {
    return c.json(
      { ok: false, error: 'Debes especificar ?version=1 (Manual), 2 (Aleatoria) o 3 (Máxima Nota).' },
      400,
    );
  }
  const data = getSurveyWorkroomQuestions(idUser, salaId, version as '1' | '2' | '3');
  return c.json({ ok: true, ...data });
});

erpRoutes.post('/encuestas/sala/:salaId/enviar', async (c) => {
  const { idUser } = c.get('authUser');
  const salaId = c.req.param('salaId');
  const body = await c.req.json().catch(() => null);
  const parsed = enviarEncuestaSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload inválido', details: parsed.error.flatten() }, 400);
  }
  const res = await submitSurveyWorkroom(idUser, salaId, parsed.data.respuestas);
  return c.json({ ok: true, ...res });
});

erpRoutes.post('/refresh', (c) => {
  const { idUser } = c.get('authUser');
  invalidateErpCache(idUser);
  return c.json({ ok: true, message: 'Caché ERP limpiada.' });
});
