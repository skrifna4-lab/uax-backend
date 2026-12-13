import { Hono } from 'hono';
import { searchPinterestImages } from '../services/pinterest.service.ts';

export interface WallpaperSearchItem {
  id: string;
  title: string;
  url: string;
  thumbUrl: string;
  proxyUrl: string;
}

const searchCache = new Map<string, { ts: number; items: WallpaperSearchItem[] }>();
const CACHE_TTL_MS = 15 * 60 * 1000;

export function buildWallpaperSearchQuery(raw: string): string {
  const clean = raw.trim().replace(/\s+/g, ' ').slice(0, 80);
  if (!clean) return '';
  if (/(wallpaper|fondo|celular)/i.test(clean)) return clean;
  return `${clean} wallpaper celular vertical`;
}

export function isAllowedPinimgUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'i.pinimg.com' || host.endsWith('.pinimg.com');
  } catch {
    return false;
  }
}

export const wallpapersRoutes = new Hono();

wallpapersRoutes.get('/search', async (c) => {
  const rawQuery = String(c.req.query('q') || '').trim();
  if (!rawQuery) {
    return c.json({ ok: false, error: 'Parámetro q requerido para buscar fondos' }, 400);
  }
  const limitRaw = Number(c.req.query('limit') || '12');
  const limit = Math.min(20, Math.max(4, Number.isFinite(limitRaw) ? Math.round(limitRaw) : 12));
  const finalQuery = buildWallpaperSearchQuery(rawQuery);
  const cacheKey = `${finalQuery.toLowerCase()}::${limit}`;

  const cached = searchCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return c.json({
      ok: true,
      cached: true,
      query: finalQuery,
      count: cached.items.length,
      items: cached.items,
    });
  }

  try {
    const results = await searchPinterestImages(finalQuery, limit);
    const items: WallpaperSearchItem[] = [];
    results.forEach((r, idx) => {
      const fullUrl = r.image_large_url || r.image_medium_url || r.image_small_url || '';
      const thumbUrl = r.image_medium_url || r.image_small_url || r.image_large_url || '';
      if (!fullUrl || !isAllowedPinimgUrl(fullUrl)) return;
      items.push({
        id: `pin_${idx}_${Buffer.from(fullUrl).toString('base64url').slice(-10)}`,
        title: (r.title || 'Fondo Pinterest').slice(0, 80),
        url: fullUrl,
        thumbUrl: thumbUrl && isAllowedPinimgUrl(thumbUrl) ? thumbUrl : fullUrl,
        proxyUrl: `/api/v1/wallpapers/proxy?url=${encodeURIComponent(fullUrl)}`,
      });
    });

    if (items.length > 0) {
      if (searchCache.size > 200) {
        const firstKey = searchCache.keys().next().value;
        if (firstKey) searchCache.delete(firstKey);
      }
      searchCache.set(cacheKey, { ts: Date.now(), items });
    }

    return c.json({
      ok: true,
      cached: false,
      query: finalQuery,
      count: items.length,
      items,
    });
  } catch (err) {
    return c.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : 'Error consultando fondos en Pinterest',
      },
      502,
    );
  }
});

wallpapersRoutes.get('/proxy', async (c) => {
  const targetUrl = String(c.req.query('url') || '').trim();
  if (!isAllowedPinimgUrl(targetUrl)) {
    return c.json({ ok: false, error: 'URL inválida: solo se permiten imágenes HTTPS de pinimg.com' }, 400);
  }

  try {
    const upstream = await fetch(targetUrl, {
      headers: {
        Referer: 'https://www.pinterest.com/',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
      },
      signal: AbortSignal.timeout(8_000),
    });
    if (!upstream.ok) {
      return c.json({ ok: false, error: `Upstream HTTP ${upstream.status}` }, 502);
    }
    const contentType = upstream.headers.get('content-type') || 'image/jpeg';
    if (!contentType.toLowerCase().startsWith('image/')) {
      return c.json({ ok: false, error: 'El recurso remoto no es una imagen válida' }, 400);
    }
    const buf = await upstream.arrayBuffer();
    return new Response(buf, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=86400',
      },
    });
  } catch (err) {
    return c.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : 'No se pudo descargar el wallpaper',
      },
      504,
    );
  }
});
