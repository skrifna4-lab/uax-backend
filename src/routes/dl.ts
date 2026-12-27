import { Hono, type Context } from 'hono';
import { createStreamingZip, type StreamingZipSource } from '../lib/zip.ts';
import {
  buildContentDisposition,
  verifyFileDownloadToken,
  verifyMcpVersionTagActive,
  verifyZipBundleToken,
} from '../mcp/mcp-file-proxy.service.ts';
import { AulaError, openAulaFileStream } from '../services/aula.service.ts';

export const dlRoutes = new Hono();

async function handleSingleFileProxy(c: Context, headOnly: boolean) {
  const token = c.req.param('token') || '';
  const payload = verifyFileDownloadToken(token);
  if (!payload) {
    return c.json(
      { ok: false, error: 'Enlace de descarga inválido o expirado. Pide un enlace nuevo al asistente IA.' },
      401,
    );
  }

  const active = await verifyMcpVersionTagActive(payload.u, payload.mv);
  if (!active) {
    return c.json(
      { ok: false, error: 'El acceso MCP que generó este enlace fue revocado o regenerado.' },
      403,
    );
  }

  const inline = c.req.query('inline') === '1' || c.req.query('inline') === 'true';

  try {
    const file = await openAulaFileStream(payload.u, payload.p, {
      headOnly,
      timeoutMs: 30_000,
    });
    const finalFilename = payload.n || file.filename || 'archivo';
    const headers: Record<string, string> = {
      'Content-Type': file.contentType || 'application/octet-stream',
      'Content-Disposition': buildContentDisposition(finalFilename, inline ? 'inline' : 'attachment'),
      'Cache-Control': 'private, max-age=600',
      'X-Robots-Tag': 'noindex, nofollow',
      'X-Content-Type-Options': 'nosniff',
      'X-Accel-Buffering': 'no',
    };
    if (file.contentLength !== null && file.contentLength >= 0) {
      headers['Content-Length'] = String(file.contentLength);
    }

    if (headOnly || !file.stream) {
      return new Response(null, { status: 200, headers });
    }
    return new Response(file.stream, { status: 200, headers });
  } catch (err) {
    if (err instanceof AulaError) {
      return c.json({ ok: false, error: err.message }, err.status as 400);
    }
    console.error('[dl:file]', err);
    return c.json(
      { ok: false, error: 'No se pudo descargar el archivo desde el campus virtual.' },
      502,
    );
  }
}

async function handleZipBundleProxy(c: Context, headOnly: boolean) {
  const token = c.req.param('token') || '';
  const payload = verifyZipBundleToken(token);
  if (!payload) {
    return c.json(
      { ok: false, error: 'Enlace ZIP inválido o expirado. Pide un paquete ZIP nuevo al asistente IA.' },
      401,
    );
  }

  const active = await verifyMcpVersionTagActive(payload.u, payload.mv);
  if (!active) {
    return c.json(
      { ok: false, error: 'El acceso MCP que generó este paquete ZIP fue revocado o regenerado.' },
      403,
    );
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/zip',
    'Content-Disposition': buildContentDisposition(payload.z, 'attachment'),
    'Cache-Control': 'private, no-store',
    'X-Robots-Tag': 'noindex, nofollow',
    'X-Content-Type-Options': 'nosniff',
    'X-Accel-Buffering': 'no',
  };

  if (headOnly) {
    return new Response(null, { status: 200, headers });
  }

  const sources: StreamingZipSource[] = payload.f.map(([moodlePath, entryName]) => ({
    name: entryName,
    openStream: async () => {
      const opened = await openAulaFileStream(payload.u, moodlePath, {
        headOnly: false,
        timeoutMs: 25_000,
      });
      if (!opened.stream) {
        throw new Error('Moodle devolvió un stream vacío.');
      }
      return opened.stream;
    },
  }));

  const zipStream = createStreamingZip(sources, { maxTotalBytes: 150 * 1024 * 1024 });
  return new Response(zipStream, { status: 200, headers });
}

dlRoutes.get('/f/:token', (c) => handleSingleFileProxy(c, false));
dlRoutes.get('/f/:token/:filename', (c) => handleSingleFileProxy(c, false));
dlRoutes.on('HEAD', '/f/:token', (c) => handleSingleFileProxy(c, true));
dlRoutes.on('HEAD', '/f/:token/:filename', (c) => handleSingleFileProxy(c, true));

dlRoutes.get('/zip/:token', (c) => handleZipBundleProxy(c, false));
dlRoutes.get('/zip/:token/:zipname', (c) => handleZipBundleProxy(c, false));
dlRoutes.on('HEAD', '/zip/:token', (c) => handleZipBundleProxy(c, true));
dlRoutes.on('HEAD', '/zip/:token/:zipname', (c) => handleZipBundleProxy(c, true));
