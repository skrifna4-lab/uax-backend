import { createHash } from 'node:crypto';
import { query } from '../lib/db.ts';
import { mapConcurrent } from '../lib/http-pool.ts';
import { optimizePhotoToWebp } from '../lib/optimizer.ts';
import { DEFAULT_BUCKET, uploadFile } from '../lib/storage.ts';

const PINTEREST_HEADERS = {
  accept: 'application/json, text/javascript, */*; q=0.01',
  'accept-language': 'es-ES,es;q=0.9,en;q=0.8',
  referer: 'https://id.pinterest.com/',
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  'x-app-version': 'c056fb7',
  'x-pinterest-appstate': 'active',
  'x-pinterest-pws-handler': 'www/index.js',
  'x-requested-with': 'XMLHttpRequest',
};

const STOP_WORDS = new Set([
  'de',
  'del',
  'la',
  'las',
  'el',
  'los',
  'un',
  'una',
  'unos',
  'unas',
  'y',
  'o',
  'en',
  'con',
  'por',
  'para',
  'al',
  'a',
  'sobre',
  'trabajo',
  'trabajos',
  'individual',
  'grupal',
  'practica',
  'práctica',
  'calificada',
  'ejercicios',
  'ejercicio',
  'propuestos',
  'propuesto',
  'tarea',
  'tareas',
  'actividad',
  'actividades',
  'nro',
  'numero',
  'número',
  'num',
  'no',
  'semana',
  'unidad',
  'ficha',
  'guia',
  'guía',
  'informe',
  'evaluacion',
  'evaluación',
  'examen',
  'parcial',
  'final',
  'desarrollar',
  'realizar',
  'elaborar',
  'optimizar',
  'presentar',
  'subir',
  'resolver',
  'software',
]);

// Caché en RAM para no repetir consultas a DB ni a Pinterest
const memoryCovers = new Map<string, string | null>();
const inflightCovers = new Map<string, Promise<string | null>>();
let coversPreloaded = false;

export async function preloadPinterestCoversCache(): Promise<number> {
  try {
    const { rows } = await query<{ query_key: string; cover_url: string }>(
      `SELECT query_key, cover_url FROM uax.pinterest_covers LIMIT 2000`,
    );
    for (const row of rows) {
      if (row.query_key && row.cover_url) {
        memoryCovers.set(row.query_key, row.cover_url);
      }
    }
    coversPreloaded = true;
    return rows.length;
  } catch {
    return 0;
  }
}

export function getCachedCoverSync(taskTitle: string, courseName?: string): string | null {
  const { queryKey } = buildPinterestSearchQuery(taskTitle, courseName);
  return memoryCovers.get(queryKey) ?? null;
}

export function warmCoversInBackground<T extends { title: string; course?: string }>(
  items: T[],
  maxFetch = 6,
): void {
  if (!items || items.length === 0) return;
  void resolveCoversForRadarItems(items, { maxFetch, budgetMs: 6_000 }).catch(() => {});
}

function cleanTokens(raw: string): string[] {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/n[°º]/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !/^\d+$/.test(w) && !STOP_WORDS.has(w));
}

export function buildPinterestSearchQuery(
  taskTitle: string,
  courseName?: string,
): { queryKey: string; query: string } {
  const titleTokens = cleanTokens(taskTitle || '');
  const courseTokens = cleanTokens(courseName || '');

  const merged: string[] = [];
  for (const tk of [...titleTokens, ...courseTokens]) {
    if (!merged.includes(tk)) merged.push(tk);
    if (merged.length >= 5) break;
  }

  const core = merged.length > 0 ? merged.join(' ') : 'universidad ingenieria estudio';
  const queryText = `${core} minimalista dark aesthetic`;
  const slug = merged.join('_').slice(0, 48) || 'estudio';
  const digest = createHash('sha1').update(core).digest('hex').slice(0, 10);

  return {
    queryKey: `${slug}_${digest}`,
    query: queryText,
  };
}

interface PinterestResult {
  title: string;
  image_large_url: string | null;
  image_medium_url: string | null;
  image_small_url: string | null;
}

export async function searchPinterestImages(
  searchQuery: string,
  maxResults = 6,
): Promise<PinterestResult[]> {
  const encodedQuery = encodeURIComponent(searchQuery);
  const url = `https://id.pinterest.com/resource/BaseSearchResource/get/?source_url=%2Fsearch%2Fpins%2F%3Fq%3D${encodedQuery}%26rs%3Dtyped&data=%7B%22options%22%3A%7B%22query%22%3A%22${encodedQuery}%22%2C%22scope%22%3A%22pins%22%2C%22rs%22%3A%22typed%22%7D%2C%22context%22%3A%7B%7D%7D`;

  const res = await fetch(url, {
    headers: PINTEREST_HEADERS,
    signal: AbortSignal.timeout(6_000),
  });
  if (!res.ok) {
    throw new Error(`Pinterest respondió HTTP ${res.status}`);
  }

  const data = (await res.json()) as {
    resource_response?: {
      data?: {
        results?: Array<{
          grid_title?: string;
          title?: string;
          images?: Record<string, { url?: string }>;
        }>;
      };
    };
  };

  const rawResults = data?.resource_response?.data?.results;
  if (!Array.isArray(rawResults)) return [];

  return rawResults
    .map((item) => {
      if (!item?.images) return null;
      const imageKeys = Object.keys(item.images);
      const mediumKey = imageKeys.find((k) => /4\d{2}x|5\d{2}x|6\d{2}x/.test(k)) || imageKeys[0];
      return {
        title: item.grid_title || item.title || 'Portada',
        image_large_url: item.images.orig?.url || null,
        image_medium_url: (mediumKey ? item.images[mediumKey]?.url : null) || null,
        image_small_url: item.images['236x']?.url || null,
      };
    })
    .filter((item): item is PinterestResult => Boolean(item))
    .slice(0, maxResults);
}

async function fetchAndStoreCover(
  queryKey: string,
  searchQuery: string,
  excludeUrls?: Set<string>,
): Promise<string | null> {
  // 1. Verificar en PostgreSQL antes de tocar Pinterest
  const existing = await query<{ cover_url: string }>(
    `SELECT cover_url FROM uax.pinterest_covers WHERE query_key = $1 LIMIT 1`,
    [queryKey],
  ).catch(() => ({ rows: [] as Array<{ cover_url: string }> }));

  if (existing.rows[0]?.cover_url) {
    memoryCovers.set(queryKey, existing.rows[0].cover_url);
    return existing.rows[0].cover_url;
  }

  // 2. Buscar en Pinterest (BaseSearchResource)
  let candidates: PinterestResult[] = [];
  try {
    candidates = await searchPinterestImages(searchQuery, 8);
  } catch {
    return null;
  }

  for (const item of candidates) {
    const srcUrl = item.image_medium_url || item.image_large_url || item.image_small_url;
    if (!srcUrl || (excludeUrls && excludeUrls.has(srcUrl))) continue;

    let finalUrl = srcUrl;
    let storagePath: string | null = null;
    let width: number | null = null;
    let height: number | null = null;
    let sizeBytes: number | null = null;

    try {
      const imgRes = await fetch(srcUrl, {
        headers: { Referer: 'https://www.pinterest.com/' },
        signal: AbortSignal.timeout(6_000),
      });
      if (!imgRes.ok) continue;

      const rawBuf = Buffer.from(await imgRes.arrayBuffer());
      if (rawBuf.byteLength < 1024) continue;

      try {
        const opt = await optimizePhotoToWebp(rawBuf, 640, 78);
        const uploaded = await uploadFile({
          buffer: opt.buffer,
          storagePath: `covers/${queryKey}.webp`,
          contentType: 'image/webp',
          bucket: DEFAULT_BUCKET,
          upsert: true,
          cacheControl: '2592000',
        });
        finalUrl = uploaded.publicUrl;
        storagePath = uploaded.path;
        width = opt.width;
        height = opt.height;
        sizeBytes = uploaded.sizeBytes;
      } catch {
        // Fallback: usar URL directa verificada si el upload a Storage falla
        sizeBytes = rawBuf.byteLength;
      }

      await query(
        `INSERT INTO uax.pinterest_covers
           (query_key, query_raw, source_url, cover_url, storage_path, width, height, size_bytes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (query_key) DO UPDATE SET
           cover_url = EXCLUDED.cover_url,
           storage_path = COALESCE(EXCLUDED.storage_path, uax.pinterest_covers.storage_path),
           width = COALESCE(EXCLUDED.width, uax.pinterest_covers.width),
           height = COALESCE(EXCLUDED.height, uax.pinterest_covers.height),
           size_bytes = COALESCE(EXCLUDED.size_bytes, uax.pinterest_covers.size_bytes)`,
        [queryKey, searchQuery, srcUrl, finalUrl, storagePath, width, height, sizeBytes],
      ).catch(() => {});

      memoryCovers.set(queryKey, finalUrl);
      return finalUrl;
    } catch {
      continue;
    }
  }

  return null;
}

/**
 * Resuelve la portada Pinterest para una tarea (RAM -> DB -> Pinterest + WebP Storage).
 * Nunca vuelve a consultar Pinterest para una clave ya cacheada en PostgreSQL.
 */
export async function resolveTaskCover(
  taskTitle: string,
  courseName?: string,
): Promise<string | null> {
  const { queryKey, query: searchQuery } = buildPinterestSearchQuery(taskTitle, courseName);

  if (memoryCovers.has(queryKey)) {
    return memoryCovers.get(queryKey) ?? null;
  }

  const pending = inflightCovers.get(queryKey);
  if (pending) return pending;

  const job = fetchAndStoreCover(queryKey, searchQuery).finally(() => {
    inflightCovers.delete(queryKey);
  });
  inflightCovers.set(queryKey, job);
  return job;
}

export async function resolveCustomCover(
  queryKey: string,
  searchQuery: string,
  excludeUrls?: Set<string>,
): Promise<string | null> {
  if (memoryCovers.has(queryKey)) {
    const cached = memoryCovers.get(queryKey) ?? null;
    if (cached && (!excludeUrls || !excludeUrls.has(cached))) {
      return cached;
    }
  }

  const pending = inflightCovers.get(queryKey);
  if (pending) return pending;

  const job = fetchAndStoreCover(queryKey, searchQuery, excludeUrls).finally(() => {
    inflightCovers.delete(queryKey);
  });
  inflightCovers.set(queryKey, job);
  return job;
}

/**
 * Resuelve en lote portadas para tareas del radar sin bloquear demasiado la respuesta:
 * - Lee todas las ya cacheadas en BD en 1 sola consulta.
 * - Solo consulta Pinterest para hasta `maxFetch` faltantes bajo un presupuesto máximo `budgetMs`.
 */
export async function resolveCoversForRadarItems<
  T extends { title: string; course?: string },
>(
  items: T[],
  options?: { maxFetch?: number; budgetMs?: number },
): Promise<Map<number, string | null>> {
  const result = new Map<number, string | null>();
  if (items.length === 0) return result;

  const keyed = items.map((item, index) => ({
    index,
    title: item.title,
    course: item.course,
    ...buildPinterestSearchQuery(item.title, item.course),
  }));

  const uniqueKeys = Array.from(new Set(keyed.map((k) => k.queryKey)));
  const unresolvedKeys = uniqueKeys.filter((k) => !memoryCovers.has(k));

  if (unresolvedKeys.length > 0 && !coversPreloaded) {
    const dbRes = await query<{ query_key: string; cover_url: string }>(
      `SELECT query_key, cover_url FROM uax.pinterest_covers WHERE query_key = ANY($1::text[])`,
      [unresolvedKeys],
    ).catch(() => ({ rows: [] as Array<{ query_key: string; cover_url: string }> }));

    for (const row of dbRes.rows) {
      memoryCovers.set(row.query_key, row.cover_url);
    }
  }

  const missingSpecs: Array<{ queryKey: string; title: string; course?: string }> = [];
  const seenMissing = new Set<string>();
  const maxFetch = options?.maxFetch ?? 8;

  for (const k of keyed) {
    if (memoryCovers.has(k.queryKey)) {
      result.set(k.index, memoryCovers.get(k.queryKey) ?? null);
    } else if (!seenMissing.has(k.queryKey) && missingSpecs.length < maxFetch) {
      seenMissing.add(k.queryKey);
      missingSpecs.push({ queryKey: k.queryKey, title: k.title, course: k.course });
    }
  }

  if (missingSpecs.length > 0) {
    const budgetMs = options?.budgetMs ?? 5_000;
    const fetchAll = mapConcurrent(missingSpecs, 4, async (spec) => {
      await resolveTaskCover(spec.title, spec.course).catch(() => null);
    });

    await Promise.race([
      fetchAll,
      new Promise<void>((resolve) => setTimeout(resolve, budgetMs)),
    ]);

    for (const k of keyed) {
      if (memoryCovers.has(k.queryKey)) {
        result.set(k.index, memoryCovers.get(k.queryKey) ?? null);
      }
    }
  }

  return result;
}
