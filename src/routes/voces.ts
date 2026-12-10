import { Hono } from 'hono';
import { z } from 'zod';
import { type AuthEnv, requireUserAuth } from '../lib/auth-token.ts';
import { globalCache } from '../lib/cache.ts';
import { query } from '../lib/db.ts';
import { mapConcurrent } from '../lib/http-pool.ts';
import {
  type CatalogoCursoRow,
  type CursoAudioRow,
  type ModeloVozRow,
  type PiezaFijaRow,
  type SalonAudioRow,
  ensureCourseAndAudio,
  ensureOpusForCourse,
  ensureOpusForPiece,
  ensureOpusForSalon,
  fetchAudioBytesCached,
  generateAndStoreSalonAudio,
  normalizeCourseKey,
  resolveCatalogCourse,
} from '../lib/voz.ts';
import { purifyCourseName, purifyRoom } from '../lib/purify.ts';
import { getAulaCourses } from '../services/aula.service.ts';
import { fetchErpReport } from '../services/erp.service.ts';
import { findUserById } from '../services/uax-db.service.ts';

const precargarSchema = z.object({
  voiceId: z.string().trim().min(1),
  cursos: z
    .array(
      z.object({
        nombre: z.string().trim().min(1),
        moodleCourseId: z.string().trim().optional(),
        docente: z.string().trim().optional(),
        textoLocucion: z.string().trim().optional(),
      }),
    )
    .default([]),
  incluirPiezasFijas: z.boolean().default(true),
  generarFaltantes: z.boolean().default(true),
});

const asegurarCursoSchema = z.object({
  voiceId: z.string().trim().min(1),
  nombreCurso: z.string().trim().min(1),
  moodleCourseId: z.string().trim().optional(),
  docenteRef: z.string().trim().optional(),
  textoLocucion: z.string().trim().optional(),
  force: z.boolean().optional().default(false),
});

const packSchema = z.object({
  voiceId: z.string().trim().min(1).optional(),
  cursos: z
    .array(
      z.object({
        nombre: z.string().trim().min(1),
        moodleCourseId: z.string().trim().optional(),
        docente: z.string().trim().optional(),
        textoLocucion: z.string().trim().optional(),
      }),
    )
    .optional(),
  salones: z.array(z.string().trim().min(1)).optional(),
  incluirPiezasFijas: z.boolean().optional().default(true),
  incluirSalones: z.boolean().optional().default(true),
  generarFaltantes: z.boolean().optional().default(true),
  formato: z.enum(['opus', 'mp3']).optional().default('opus'),
  inline: z.boolean().optional().default(true),
});

async function getActiveVoice(voiceId: string): Promise<ModeloVozRow | null> {
  const { value } = await globalCache.getOrFetch(
    `voz:model:${voiceId}`,
    10 * 60 * 1000,
    async () => {
      const { rows } = await query<ModeloVozRow>(
        `SELECT id, nombre_visible, descripcion, activo, es_default, orden
         FROM uax.modelos_voz
         WHERE id = $1 AND activo = TRUE
         LIMIT 1`,
        [voiceId],
      );
      return rows[0] ?? null;
    },
  );
  return value;
}

export const vocesRoutes = new Hono<AuthEnv>();

vocesRoutes.get('/', async (c) => {
  const { rows } = await query<ModeloVozRow>(
    `SELECT id, nombre_visible, descripcion, activo, es_default, orden
     FROM uax.modelos_voz
     WHERE activo = TRUE
     ORDER BY orden ASC, id ASC`,
  );

  return c.json({
    ok: true,
    count: rows.length,
    voces: rows,
  });
});

vocesRoutes.get('/:voiceId/piezas', async (c) => {
  const voiceId = c.req.param('voiceId');
  const voice = await getActiveVoice(voiceId);
  if (!voice) {
    return c.json({ ok: false, error: `Modelo de voz "${voiceId}" no encontrado o inactivo` }, 404);
  }

  const { rows } = await query<PiezaFijaRow>(
    `SELECT id, voice_model_id, categoria, clave, texto, audio_url, storage_path, mime_type, duration_ms, size_bytes::int AS size_bytes
     FROM uax.voz_piezas_fijas
     WHERE voice_model_id = $1
     ORDER BY categoria ASC, clave ASC`,
    [voiceId],
  );

  return c.json({
    ok: true,
    voiceId,
    count: rows.length,
    piezas: rows,
  });
});

vocesRoutes.get('/:voiceId/cursos', async (c) => {
  const voiceId = c.req.param('voiceId');
  const voice = await getActiveVoice(voiceId);
  if (!voice) {
    return c.json({ ok: false, error: `Modelo de voz "${voiceId}" no encontrado o inactivo` }, 404);
  }

  const { rows } = await query(
    `SELECT a.id,
            a.curso_key,
            c.moodle_course_id,
            c.nombre_oficial,
            c.docente_ref,
            a.voice_model_id,
            a.texto_usado,
            a.audio_url,
            a.storage_path,
            a.mime_type,
            a.duration_ms,
            a.size_bytes::int AS size_bytes
     FROM uax.voz_audios_cursos a
     JOIN uax.catalogo_cursos c ON c.curso_key = a.curso_key
     WHERE a.voice_model_id = $1
     ORDER BY c.nombre_oficial ASC`,
    [voiceId],
  );

  return c.json({
    ok: true,
    voiceId,
    count: rows.length,
    cursos: rows,
  });
});

vocesRoutes.post('/precargar', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = precargarSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload inválido', details: parsed.error.flatten() }, 400);
  }

  const { voiceId, cursos, incluirPiezasFijas, generarFaltantes } = parsed.data;
  const voice = await getActiveVoice(voiceId);
  if (!voice) {
    return c.json({ ok: false, error: `Modelo de voz "${voiceId}" no encontrado o inactivo` }, 404);
  }

  let piezasFijas: PiezaFijaRow[] = [];
  if (incluirPiezasFijas) {
    const res = await query<PiezaFijaRow>(
      `SELECT id, voice_model_id, categoria, clave, texto, audio_url, storage_path, mime_type, duration_ms, size_bytes::int AS size_bytes
       FROM uax.voz_piezas_fijas
       WHERE voice_model_id = $1
       ORDER BY categoria ASC, clave ASC`,
      [voiceId],
    );
    piezasFijas = res.rows;
  }

  let recienGenerados = 0;
  const cursosManifest: Array<{
    cursoKey: string;
    moodleCourseId: string | null;
    nombreOficial: string;
    texto: string;
    audioUrl: string | null;
    storagePath: string | null;
    durationMs: number | null;
    sizeBytes: number;
    generatedNow: boolean;
  }> = [];

  for (const item of cursos) {
    if (generarFaltantes) {
      const ensured = await ensureCourseAndAudio({
        voiceId,
        nombreCurso: item.nombre,
        moodleCourseId: item.moodleCourseId,
        docenteRef: item.docente,
        textoLocucion: item.textoLocucion,
      });
      if (ensured.created) recienGenerados++;
      cursosManifest.push({
        cursoKey: ensured.course.curso_key,
        moodleCourseId: ensured.course.moodle_course_id,
        nombreOficial: ensured.course.nombre_oficial,
        texto: ensured.audio.texto_usado,
        audioUrl: ensured.audio.audio_url,
        storagePath: ensured.audio.storage_path,
        durationMs: ensured.audio.duration_ms,
        sizeBytes: ensured.audio.size_bytes,
        generatedNow: ensured.created,
      });
    } else {
      const course = await resolveCatalogCourse({
        nombreCurso: item.nombre,
        moodleCourseId: item.moodleCourseId,
        docenteRef: item.docente,
        textoLocucion: item.textoLocucion,
      });
      const existing = await query<CursoAudioRow>(
        `SELECT id, curso_key, voice_model_id, texto_usado, audio_url, storage_path, mime_type, duration_ms, size_bytes::int AS size_bytes
         FROM uax.voz_audios_cursos
         WHERE curso_key = $1 AND voice_model_id = $2
         LIMIT 1`,
        [course.curso_key, voiceId],
      );
      const audio = existing.rows[0];
      cursosManifest.push({
        cursoKey: course.curso_key,
        moodleCourseId: course.moodle_course_id,
        nombreOficial: course.nombre_oficial,
        texto: audio?.texto_usado ?? course.texto_locucion,
        audioUrl: audio?.audio_url ?? null,
        storagePath: audio?.storage_path ?? null,
        durationMs: audio?.duration_ms ?? null,
        sizeBytes: audio?.size_bytes ?? 0,
        generatedNow: false,
      });
    }
  }

  const fixedSize = piezasFijas.reduce((acc, p) => acc + Number(p.size_bytes || 0), 0);
  const cursosSize = cursosManifest.reduce((acc, item) => acc + Number(item.sizeBytes || 0), 0);
  const cursosConAudio = cursosManifest.filter((item) => Boolean(item.audioUrl)).length;

  return c.json({
    ok: true,
    voiceId,
    totalFiles: piezasFijas.length + cursosConAudio,
    totalSizeBytes: fixedSize + cursosSize,
    recienGenerados,
    piezasFijas: piezasFijas.map((p) => ({
      categoria: p.categoria,
      clave: p.clave,
      texto: p.texto,
      audioUrl: p.audio_url,
      storagePath: p.storage_path,
      durationMs: p.duration_ms,
      sizeBytes: Number(p.size_bytes),
    })),
    cursos: cursosManifest,
  });
});

vocesRoutes.get('/:voiceId/salones', async (c) => {
  const voiceId = c.req.param('voiceId');
  const voice = await getActiveVoice(voiceId);
  if (!voice) {
    return c.json({ ok: false, error: `Modelo de voz "${voiceId}" no encontrado o inactivo` }, 404);
  }

  const { rows } = await query<SalonAudioRow>(
    `SELECT id, salon_key, salon_label, pabellon, numero, voice_model_id, texto_usado,
            audio_url, storage_path, mime_type, duration_ms, size_bytes::int AS size_bytes,
            opus_url, opus_path, opus_size_bytes::int AS opus_size_bytes
     FROM uax.voz_audios_salones
     WHERE voice_model_id = $1
     ORDER BY pabellon ASC, numero ASC`,
    [voiceId],
  );

  return c.json({
    ok: true,
    voiceId,
    count: rows.length,
    salones: rows,
  });
});

vocesRoutes.get('/:voiceId/ensamblar', async (c) => {
  const voiceId = c.req.param('voiceId');
  const bloque = (c.req.query('bloque') || '').trim();
  const frase = (c.req.query('frase') || '').trim();
  const cursoParam = (c.req.query('curso') || '').trim();
  const salonParam = (c.req.query('salon') || '').trim();

  const voice = await getActiveVoice(voiceId);
  if (!voice) {
    return c.json({ ok: false, error: `Modelo de voz "${voiceId}" no encontrado o inactivo` }, 404);
  }

  if (!bloque && !frase && !cursoParam && !salonParam) {
    return c.json(
      { ok: false, error: 'Debes indicar al menos ?bloque=, ?frase=, ?curso= o ?salon=' },
      400,
    );
  }

  const parts: Array<{
    role: 'frase' | 'horario' | 'curso' | 'salon';
    key: string;
    texto: string;
    audioUrl: string;
    opusUrl: string | null;
    durationMs: number | null;
    sizeBytes: number;
  }> = [];

  if (frase) {
    const fRes = await query<PiezaFijaRow>(
      `SELECT id, voice_model_id, categoria, clave, texto, audio_url, storage_path, mime_type, duration_ms, size_bytes::int AS size_bytes, opus_url
       FROM uax.voz_piezas_fijas
       WHERE voice_model_id = $1 AND categoria = 'frase_sistema' AND clave = $2
       LIMIT 1`,
      [voiceId, frase],
    );
    const row = fRes.rows[0];
    if (!row) {
      return c.json({ ok: false, error: `Frase "${frase}" no encontrada para voz "${voiceId}"` }, 404);
    }
    parts.push({
      role: 'frase',
      key: row.clave,
      texto: row.texto,
      audioUrl: row.audio_url,
      opusUrl: row.opus_url ?? null,
      durationMs: row.duration_ms,
      sizeBytes: Number(row.size_bytes),
    });
  }

  if (bloque) {
    const bRes = await query<PiezaFijaRow>(
      `SELECT id, voice_model_id, categoria, clave, texto, audio_url, storage_path, mime_type, duration_ms, size_bytes::int AS size_bytes, opus_url
       FROM uax.voz_piezas_fijas
       WHERE voice_model_id = $1 AND categoria = 'horario_bloque' AND clave = $2
       LIMIT 1`,
      [voiceId, bloque],
    );
    const row = bRes.rows[0];
    if (!row) {
      return c.json({ ok: false, error: `Bloque "${bloque}" no encontrado para voz "${voiceId}"` }, 404);
    }
    parts.push({
      role: 'horario',
      key: row.clave,
      texto: row.texto,
      audioUrl: row.audio_url,
      opusUrl: row.opus_url ?? null,
      durationMs: row.duration_ms,
      sizeBytes: Number(row.size_bytes),
    });
  }

  if (cursoParam) {
    const cRes = await query<
      CursoAudioRow & { nombre_oficial: string; moodle_course_id: string | null }
    >(
      `SELECT a.id, a.curso_key, a.voice_model_id, a.texto_usado, a.audio_url, a.storage_path,
              a.mime_type, a.duration_ms, a.size_bytes::int AS size_bytes, a.opus_url,
              c.nombre_oficial, c.moodle_course_id
       FROM uax.voz_audios_cursos a
       JOIN uax.catalogo_cursos c ON c.curso_key = a.curso_key
       WHERE a.voice_model_id = $1
         AND (
           c.curso_key = $2
           OR c.moodle_course_id = $2
           OR LOWER(c.nombre_oficial) = LOWER($2)
           OR EXISTS (SELECT 1 FROM unnest(c.aliases) al WHERE LOWER(al) = LOWER($2))
         )
       LIMIT 1`,
      [voiceId, cursoParam],
    );
    const row = cRes.rows[0];
    if (!row) {
      return c.json(
        { ok: false, error: `Audio del curso "${cursoParam}" no encontrado para voz "${voiceId}"` },
        404,
      );
    }
    parts.push({
      role: 'curso',
      key: row.curso_key,
      texto: row.texto_usado,
      audioUrl: row.audio_url,
      opusUrl: row.opus_url ?? null,
      durationMs: row.duration_ms,
      sizeBytes: Number(row.size_bytes),
    });
  }

  if (salonParam) {
    const pureSalon = purifyRoom(salonParam);
    const sRes = await query<SalonAudioRow>(
      `SELECT id, salon_key, salon_label, pabellon, numero, voice_model_id, texto_usado,
              audio_url, storage_path, mime_type, duration_ms, size_bytes::int AS size_bytes, opus_url
       FROM uax.voz_audios_salones
       WHERE voice_model_id = $1 AND (salon_key = $2 OR LOWER(salon_label) = LOWER($3))
       LIMIT 1`,
      [voiceId, pureSalon.salonKey || salonParam.toLowerCase(), pureSalon.room || salonParam],
    );
    const row = sRes.rows[0];
    if (!row) {
      return c.json(
        { ok: false, error: `Audio del salón "${salonParam}" no encontrado para voz "${voiceId}"` },
        404,
      );
    }
    parts.push({
      role: 'salon',
      key: row.salon_key,
      texto: row.texto_usado,
      audioUrl: row.audio_url,
      opusUrl: row.opus_url ?? null,
      durationMs: row.duration_ms,
      sizeBytes: Number(row.size_bytes),
    });
  }

  return c.json({
    ok: true,
    voiceId,
    totalSizeBytes: parts.reduce((acc, p) => acc + p.sizeBytes, 0),
    totalDurationMs: parts.reduce((acc, p) => acc + (p.durationMs ?? 0), 0),
    parts,
  });
});

vocesRoutes.post('/cursos/asegurar', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = asegurarCursoSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload inválido', details: parsed.error.flatten() }, 400);
  }

  const voice = await getActiveVoice(parsed.data.voiceId);
  if (!voice) {
    return c.json(
      { ok: false, error: `Modelo de voz "${parsed.data.voiceId}" no encontrado o inactivo` },
      404,
    );
  }

  const result = await ensureCourseAndAudio(parsed.data);
  return c.json(
    {
      ok: true,
      created: result.created,
      course: result.course,
      audio: result.audio,
    },
    result.created ? 201 : 200,
  );
});

/**
 * POST /api/v1/voces/pack
 * Ruta única y autenticada con el token del estudiante para precargar el paquete de audio
 * ultra-comprimido (Ogg Opus 24kbps ~128 KB en total) en UNA sola petición HTTP gzip (<10ms en caché).
 */
vocesRoutes.post('/pack', requireUserAuth, async (c) => {
  const started = performance.now();
  const { idUser } = c.get('authUser');
  const body = await c.req.json().catch(() => ({}));
  const parsed = packSchema.safeParse(body ?? {});
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload inválido', details: parsed.error.flatten() }, 400);
  }

  let targetVoiceId = parsed.data.voiceId;
  if (!targetVoiceId) {
    const { value: cachedVoice } = await globalCache.getOrFetch(
      `user:voice:${idUser}`,
      5 * 60 * 1000,
      async () => (await findUserById(idUser))?.voice_model_id || 'kumanta',
    );
    targetVoiceId = cachedVoice;
  }

  const voice = await getActiveVoice(targetVoiceId);
  if (!voice) {
    return c.json({ ok: false, error: `Modelo de voz "${targetVoiceId}" no encontrado o inactivo` }, 404);
  }

  let cursosInput = parsed.data.cursos;
  if (!cursosInput || cursosInput.length === 0) {
    try {
      const aulaCourses = await getAulaCourses(idUser);
      const active = aulaCourses.courses.filter((x) => x.classification === 'inprogress');
      const selected = active.length > 0 ? active : aulaCourses.courses.slice(0, 8);
      cursosInput = selected.map((x) => ({
        nombre: x.name,
        moodleCourseId: String(x.id),
        docente: x.teacher || undefined,
      }));
    } catch {
      cursosInput = [];
    }
  }
  cursosInput = (cursosInput ?? []).map((item) => ({
    ...item,
    nombre: purifyCourseName(item.nombre).name || item.nombre,
  }));

  let salonesInput = parsed.data.salones;
  if (parsed.data.incluirSalones && (!salonesInput || salonesInput.length === 0)) {
    try {
      const sched = (await fetchErpReport(idUser, 'schedule')) as {
        classes?: Array<{ room?: string }>;
      };
      const rooms = Array.from(
        new Set(
          (sched.classes || [])
            .map((cl) => purifyRoom(cl.room || '').room)
            .filter(Boolean),
        ),
      );
      salonesInput = rooms;
    } catch {
      salonesInput = [];
    }
  }
  const normalizedSalones = Array.from(
    new Map(
      (parsed.data.incluirSalones ? salonesInput ?? [] : [])
        .map((s) => purifyRoom(s))
        .filter((p) => Boolean(p.salonKey && p.room))
        .map((p) => [p.salonKey, p]),
    ).values(),
  ).sort((a, b) => a.salonKey.localeCompare(b.salonKey));

  const packSignature = [
    cursosInput.map((x) => x.moodleCourseId || normalizeCourseKey(x.nombre)).sort().join(','),
    normalizedSalones.map((s) => s.salonKey).join(','),
  ].join('|');
  const packCacheKey = `voces:pack:${targetVoiceId}:${parsed.data.formato}:${parsed.data.inline}:${parsed.data.incluirPiezasFijas}:${parsed.data.incluirSalones}:${packSignature}`;

  const { value: packPayload, cacheHit } = await globalCache.getOrFetch(
    packCacheKey,
    10 * 60 * 1000,
    async () => {
      const isOpus = parsed.data.formato === 'opus';

      let piezasOut: Array<Record<string, unknown>> = [];
      if (parsed.data.incluirPiezasFijas) {
        const res = await query<PiezaFijaRow>(
          `SELECT id, voice_model_id, categoria, clave, texto, audio_url, storage_path, mime_type,
                  duration_ms, size_bytes::int AS size_bytes, opus_url, opus_path, opus_size_bytes::int AS opus_size_bytes
           FROM uax.voz_piezas_fijas
           WHERE voice_model_id = $1
           ORDER BY categoria ASC, clave ASC`,
          [targetVoiceId],
        );

        piezasOut = await mapConcurrent(res.rows, 6, async (row) => {
          const piece = isOpus ? await ensureOpusForPiece(row) : row;
          const targetUrl = isOpus && piece.opus_url ? piece.opus_url : piece.audio_url;
          const bytes = parsed.data.inline ? await fetchAudioBytesCached(targetUrl) : null;
          return {
            categoria: piece.categoria,
            clave: piece.clave,
            texto: piece.texto,
            durationMs: piece.duration_ms,
            url: targetUrl,
            sizeBytes: bytes
              ? bytes.byteLength
              : Number(isOpus ? piece.opus_size_bytes ?? piece.size_bytes : piece.size_bytes),
            ...(bytes ? { audioBase64: Buffer.from(bytes).toString('base64') } : {}),
          };
        });
      }

      // Precarga masiva del catálogo + audios en 1 sola consulta SQL (evita N+1)
      const catalogRes = await query<CatalogoCursoRow & { audio_row?: CursoAudioRow }>(
        `SELECT curso_key, moodle_course_id, nombre_oficial, texto_locucion, docente_ref, aliases
         FROM uax.catalogo_cursos`,
      );
      const existingAudiosRes = await query<CursoAudioRow>(
        `SELECT id, curso_key, voice_model_id, texto_usado, audio_url, storage_path, mime_type,
                duration_ms, size_bytes::int AS size_bytes, opus_url, opus_path, opus_size_bytes::int AS opus_size_bytes
         FROM uax.voz_audios_cursos
         WHERE voice_model_id = $1`,
        [targetVoiceId],
      );
      const audioByKey = new Map(existingAudiosRes.rows.map((a) => [a.curso_key, a]));

      const findCatalogFast = (item: { nombre: string; moodleCourseId?: string }) => {
        const key = normalizeCourseKey(item.nombre);
        const lowName = item.nombre.trim().toLowerCase();
        const mid = item.moodleCourseId?.trim();
        return catalogRes.rows.find(
          (c) =>
            (mid && c.moodle_course_id === mid) ||
            c.curso_key === key ||
            c.nombre_oficial.toLowerCase() === lowName ||
            c.aliases.some((al) => al.toLowerCase() === lowName),
        );
      };

      let recienGenerados = 0;
      const cursosOut = await mapConcurrent(cursosInput, 4, async (item) => {
        let course = findCatalogFast(item);
        let audioRow = course ? audioByKey.get(course.curso_key) ?? null : null;
        let generatedNow = false;

        if (!course || !audioRow) {
          if (parsed.data.generarFaltantes) {
            const ensured = await ensureCourseAndAudio({
              voiceId: targetVoiceId,
              nombreCurso: item.nombre,
              moodleCourseId: item.moodleCourseId,
              docenteRef: item.docente,
              textoLocucion: item.textoLocucion,
            });
            if (ensured.created) recienGenerados++;
            generatedNow = ensured.created;
            course = ensured.course;
            audioRow = ensured.audio;
          } else if (!course) {
            course = await resolveCatalogCourse({
              nombreCurso: item.nombre,
              moodleCourseId: item.moodleCourseId,
              docenteRef: item.docente,
              textoLocucion: item.textoLocucion,
            });
          }
        }

        if (!audioRow) {
          return {
            cursoKey: course.curso_key,
            moodleCourseId: course.moodle_course_id,
            nombreOficial: course.nombre_oficial,
            texto: course.texto_locucion,
            url: null,
            durationMs: null,
            sizeBytes: 0,
            generatedNow,
          };
        }

        const readyRow = isOpus ? await ensureOpusForCourse(audioRow) : audioRow;
        const targetUrl = isOpus && readyRow.opus_url ? readyRow.opus_url : readyRow.audio_url;
        const bytes = parsed.data.inline ? await fetchAudioBytesCached(targetUrl) : null;

        return {
          cursoKey: readyRow.curso_key,
          moodleCourseId: course.moodle_course_id,
          nombreOficial: course.nombre_oficial,
          texto: readyRow.texto_usado,
          url: targetUrl,
          durationMs: readyRow.duration_ms,
          sizeBytes: bytes
            ? bytes.byteLength
            : Number(
                isOpus ? readyRow.opus_size_bytes ?? readyRow.size_bytes : readyRow.size_bytes,
              ),
          generatedNow,
          ...(bytes ? { audioBase64: Buffer.from(bytes).toString('base64') } : {}),
        };
      });

      const existingSalonesRes = await query<SalonAudioRow>(
        `SELECT id, salon_key, salon_label, pabellon, numero, voice_model_id, texto_usado,
                audio_url, storage_path, mime_type, duration_ms, size_bytes::int AS size_bytes,
                opus_url, opus_path, opus_size_bytes::int AS opus_size_bytes
         FROM uax.voz_audios_salones
         WHERE voice_model_id = $1`,
        [targetVoiceId],
      );
      const salonByKey = new Map(existingSalonesRes.rows.map((s) => [s.salon_key, s]));

      const salonesOut = parsed.data.incluirSalones
        ? await mapConcurrent(normalizedSalones, 4, async (salonSpec) => {
            let salonRow = salonByKey.get(salonSpec.salonKey) ?? null;
            let generatedNow = false;
            if (!salonRow && parsed.data.generarFaltantes) {
              try {
                const ensured = await generateAndStoreSalonAudio({
                  voiceId: targetVoiceId,
                  salonLabel: salonSpec.room,
                });
                salonRow = ensured.row;
                generatedNow = ensured.created;
                if (ensured.created) recienGenerados++;
              } catch {
                salonRow = null;
              }
            }
            if (!salonRow) {
              return {
                salonKey: salonSpec.salonKey,
                salonLabel: salonSpec.room,
                pabellon: salonSpec.pabellon,
                numero: salonSpec.numero,
                url: null,
                durationMs: null,
                sizeBytes: 0,
                generatedNow: false,
              };
            }
            const readyRow = isOpus ? await ensureOpusForSalon(salonRow) : salonRow;
            const targetUrl = isOpus && readyRow.opus_url ? readyRow.opus_url : readyRow.audio_url;
            const bytes = parsed.data.inline ? await fetchAudioBytesCached(targetUrl) : null;
            return {
              salonKey: readyRow.salon_key,
              salonLabel: readyRow.salon_label,
              pabellon: readyRow.pabellon,
              numero: readyRow.numero,
              texto: readyRow.texto_usado,
              url: targetUrl,
              durationMs: readyRow.duration_ms,
              sizeBytes: bytes
                ? bytes.byteLength
                : Number(
                    isOpus ? readyRow.opus_size_bytes ?? readyRow.size_bytes : readyRow.size_bytes,
                  ),
              generatedNow,
              ...(bytes ? { audioBase64: Buffer.from(bytes).toString('base64') } : {}),
            };
          })
        : [];

      const totalAudioBytes =
        piezasOut.reduce((acc, p) => acc + Number(p.sizeBytes || 0), 0) +
        cursosOut.reduce((acc, item) => acc + Number(item.sizeBytes || 0), 0) +
        salonesOut.reduce((acc, item) => acc + Number(item.sizeBytes || 0), 0);

      return {
        ok: true,
        voiceId: targetVoiceId,
        formato: parsed.data.formato,
        mimeType: isOpus ? 'audio/ogg; codecs=opus' : 'audio/mpeg',
        inline: parsed.data.inline,
        totalClips:
          piezasOut.length +
          cursosOut.filter((x) => Boolean(x.url)).length +
          salonesOut.filter((x) => Boolean(x.url)).length,
        totalAudioBytes,
        recienGenerados,
        piezasFijas: piezasOut,
        cursos: cursosOut,
        salones: salonesOut,
      };
    },
    { staleWhileRevalidateMs: 30 * 60 * 1000 },
  );

  return c.json({
    ...packPayload,
    cacheHit,
    durationMs: Math.round(performance.now() - started),
  });
});
