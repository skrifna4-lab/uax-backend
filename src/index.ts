import { app } from './app.ts';
import { env } from './config/env.ts';
import { closeDb, warmDbPool } from './lib/db.ts';
import { mcpStandaloneApp } from './mcp/mcp.routes.ts';
import { clearAllWatches, hydrateWatchesFromDb } from './services/aula.service.ts';
import {
  startBolsaMonitorScheduler,
  stopBolsaMonitorScheduler,
} from './services/bolsa-laboral.service.ts';
import { startKeepAliveScheduler, stopKeepAliveScheduler } from './services/keepalive.service.ts';
import {
  startTaskMonitorScheduler,
  stopTaskMonitorScheduler,
} from './services/notifications.service.ts';
import { preloadPinterestCoversCache } from './services/pinterest.service.ts';
import { hydrateReleaseManifestFromDb } from './services/releases.service.ts';
import { ensureUserPrefsSchema } from './services/uax-db.service.ts';

const MAX_UPLOAD_BODY_BYTES = 260 * 1024 * 1024;

const server = Bun.serve({
  hostname: env.HOST,
  port: env.PORT,
  fetch: app.fetch,
  maxRequestBodySize: MAX_UPLOAD_BODY_BYTES,
  idleTimeout: 255,
});

const publicServer =
  env.PUBLIC_PORT > 0 && env.PUBLIC_PORT !== env.PORT
    ? Bun.serve({
        hostname: env.HOST,
        port: env.PUBLIC_PORT,
        fetch: app.fetch,
        maxRequestBodySize: MAX_UPLOAD_BODY_BYTES,
        idleTimeout: 255,
      })
    : null;

const mcpServer =
  env.MCP_PORT > 0 && env.MCP_PORT !== env.PORT && env.MCP_PORT !== env.PUBLIC_PORT
    ? Bun.serve({
        hostname: env.HOST,
        port: env.MCP_PORT,
        fetch: mcpStandaloneApp.fetch,
        idleTimeout: 255,
      })
    : null;

startKeepAliveScheduler();
startTaskMonitorScheduler();
startBolsaMonitorScheduler();
void warmDbPool()
  .then(() => ensureUserPrefsSchema())
  .then(() => hydrateReleaseManifestFromDb())
  .then(() => hydrateWatchesFromDb())
  .then(() => preloadPinterestCoversCache())
  .catch(() => {});

console.log(
  `🚀 UAX Backend unificado activo en http://${server.hostname}:${server.port} (schema=${env.DB_SCHEMA}, bucket=${env.SUPABASE_STORAGE_BUCKET}, keepalive=${env.KEEPALIVE_ENABLED})`,
);
if (publicServer) {
  console.log(
    `🌐 UAX Portal & API pública activos en http://${publicServer.hostname}:${publicServer.port} (public=${env.RELEASES_PUBLIC_URL})`,
  );
}
if (mcpServer) {
  console.log(
    `🤖 UAX MCP Server dedicado activo en http://${mcpServer.hostname}:${mcpServer.port} (public=${env.MCP_PUBLIC_URL})`,
  );
}

async function shutdown(signal: string) {
  console.log(`\nRecibido ${signal}, cerrando servidor UAX...`);
  stopKeepAliveScheduler();
  stopTaskMonitorScheduler();
  stopBolsaMonitorScheduler();
  clearAllWatches();
  server.stop(true);
  publicServer?.stop(true);
  mcpServer?.stop(true);
  await closeDb();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
