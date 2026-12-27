import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { compress } from 'hono/compress';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import { env } from './config/env.ts';
import { mcpAdminRoutes, mcpServerRoutes } from './mcp/mcp.routes.ts';
import { academicoRoutes } from './routes/academico.ts';
import { actividadesRoutes } from './routes/actividades.ts';
import { aulaRoutes } from './routes/aula.ts';
import { authRoutes } from './routes/auth.ts';
import { bolsaLaboralRoutes } from './routes/bolsa-laboral.ts';
import { dlRoutes } from './routes/dl.ts';
import { erpRoutes } from './routes/erp.ts';
import { estudiantesRoutes } from './routes/estudiantes.ts';
import { buildHealthPayload, healthRoutes } from './routes/health.ts';
import { notificacionesRoutes } from './routes/notificaciones.ts';
import { releasesApiRoutes, releasesPublicRoutes } from './routes/releases.ts';
import { sesionesRoutes } from './routes/sesiones.ts';
import { storageRoutes } from './routes/storage.ts';
import { themesRoutes } from './routes/themes.ts';
import { vocesRoutes } from './routes/voces.ts';
import { wallpapersRoutes } from './routes/wallpapers.ts';
import { resolveSafePublicFile } from './services/releases.service.ts';

export const app = new Hono();

const compressMiddleware = compress();
app.use('*', logger());
app.use('*', async (c, next) => {
  if (
    c.req.path.startsWith('/mcp') ||
    c.req.path.startsWith('/apk/') ||
    c.req.path.startsWith('/dl/')
  ) {
    await next();
    return;
  }
  return compressMiddleware(c, next);
});
app.use('*', async (c, next) => {
  const started = performance.now();
  await next();
  c.header('X-Response-Time-Ms', String(Math.round(performance.now() - started)));
});
app.use(
  '*',
  cors({
    origin: env.CORS_ORIGIN === '*' ? '*' : env.CORS_ORIGIN.split(',').map((o) => o.trim()),
    allowMethods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'HEAD', 'OPTIONS'],
    allowHeaders: [
      'Content-Type',
      'Authorization',
      'X-UAX-API-Key',
      'Accept',
      'Last-Event-ID',
      'Mcp-Session-Id',
      'MCP-Protocol-Version',
    ],
    exposeHeaders: ['Mcp-Session-Id', 'MCP-Protocol-Version', 'X-Response-Time-Ms', 'Content-Disposition'],
  }),
);

function apiDiscoveryPayload() {
  return {
    ok: true,
    service: 'uax-backend',
    runtime: 'bun',
    schema: env.DB_SCHEMA,
    bucket: env.SUPABASE_STORAGE_BUCKET,
    endpoints: {
      health: '/health',
      backendHealth: '/backend-health',
      apiHealth: '/api/v1/health',
      auth: '/api/v1/auth',
      erp: '/api/v1/erp',
      aula: '/api/v1/aula',
      actividades: '/api/v1/actividades',
      mcpAdmin: '/api/v1/mcp/connection',
      mcpServer: '/mcp/:user/:token',
      fileProxy: '/dl/f/:token/:filename',
      zipProxy: '/dl/zip/:token/:zipname',
      notificaciones: '/api/v1/notificaciones',
      releases: '/api/v1/releases',
      publishPortal: '/publicar',
      versionJson: '/version.json',
      apkDownload: '/apk/uax-latest.apk',
      voces: '/api/v1/voces',
      vocesPack: '/api/v1/voces/pack',
      themes: '/api/v1/themes',
      wallpapers: '/api/v1/wallpapers/search',
      bolsa_laboral: '/api/v1/bolsa-laboral',
      storage: '/api/v1/storage',
      estudiantesLegacy: '/api/v1/estudiantes',
      sesionesLegacy: '/api/v1/estudiantes/:estudianteId/sesiones',
      academicoLegacy: '/api/v1/estudiantes/:estudianteId',
    },
  };
}

function servePublicAsset(relPath: string, noCache = false) {
  const file = resolveSafePublicFile(relPath);
  if (!file) return null;
  const content = readFileSync(file.path);
  return new Response(content, {
    status: 200,
    headers: {
      'Content-Type': file.mime,
      'Cache-Control': noCache ? 'no-store, no-cache, must-revalidate' : 'public, max-age=300',
    },
  });
}

// Interfaz principal Scrollytelling & Consola de Publicación
app.get('/', (c) => {
  const htmlRes = servePublicAsset('index.html', true);
  if (htmlRes) return htmlRes;
  return c.json(apiDiscoveryPayload());
});

app.get('/publicar', (c) => {
  const htmlRes = servePublicAsset('publish.html', true);
  if (htmlRes) return htmlRes;
  return c.json({ ok: false, error: 'Consola /publicar no encontrada' }, 404);
});
app.get('/publicar/', (c) => {
  const htmlRes = servePublicAsset('publish.html', true);
  if (htmlRes) return htmlRes;
  return c.json({ ok: false, error: 'Consola /publicar no encontrada' }, 404);
});

app.get('/api', (c) => c.json(apiDiscoveryPayload()));
app.get('/api/v1', (c) => c.json(apiDiscoveryPayload()));

const handleHealth = async (c: any) => {
  const payload = await buildHealthPayload();
  return c.json(payload, payload.ok ? 200 : 503);
};

app.get('/health', handleHealth);
app.get('/backend-health', handleHealth);

// Rutas públicas OTA (/version.json, /releases/version.json, /apk/*)
app.route('/', releasesPublicRoutes);

app.route('/api/v1/health', healthRoutes);
app.route('/api/v1/auth', authRoutes);
app.route('/api/v1/erp', erpRoutes);
app.route('/api/v1/aula', aulaRoutes);
app.route('/api/v1/actividades', actividadesRoutes);
app.route('/api/v1/mcp', mcpAdminRoutes);
app.route('/mcp', mcpServerRoutes);
app.route('/dl', dlRoutes);
app.route('/api/v1/notificaciones', notificacionesRoutes);
app.route('/api/v1/releases', releasesApiRoutes);
app.route('/api/v1/voces', vocesRoutes);
app.route('/api/v1/themes', themesRoutes);
app.route('/api/v1/wallpapers', wallpapersRoutes);
app.route('/api/v1/bolsa-laboral', bolsaLaboralRoutes);
app.route('/api/v1/storage', storageRoutes);
app.route('/api/v1/estudiantes', estudiantesRoutes);
app.route('/api/v1/estudiantes/:estudianteId/sesiones', sesionesRoutes);
app.route('/api/v1/estudiantes/:estudianteId', academicoRoutes);

// Archivos estáticos de BACKEND/public/ (incluye /screens/*, /images/*, etc.)
app.get('/*', (c, next) => {
  const path = c.req.path;
  if (
    path.startsWith('/api/') ||
    path.startsWith('/mcp/') ||
    path.startsWith('/apk/') ||
    path.includes('..')
  ) {
    return next();
  }
  const relPath = path.replace(/^\/+/, '');
  if (!relPath) return next();
  const isVolatileAsset =
    relPath.endsWith('.html') || relPath.endsWith('.css') || relPath.endsWith('.js');
  const res = servePublicAsset(relPath, isVolatileAsset);
  if (res) return res;
  return next();
});

app.notFound((c) => c.json({ ok: false, error: 'Ruta no encontrada', path: c.req.path }, 404));

app.onError((err, c) => {
  console.error('[uax-backend:error]', err);
  return c.json(
    {
      ok: false,
      error: err instanceof Error ? err.message : 'Error interno del servidor',
    },
    500,
  );
});
