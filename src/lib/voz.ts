import { randomUUID } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { globalCache } from './cache.ts';
import { query } from './db.ts';
import { formatRoomSpeechText, purifyRoom } from './purify.ts';
import { DEFAULT_BUCKET, uploadFile } from './storage.ts';

const VOZ_TTS_ENDPOINT = 'https://voz.skrifna.uk/models/tts';

export const ALLOWED_VOICES = ['ultron', 'kumanta', 'comic', 'rubi'] as const;
export type AllowedVoiceId = (typeof ALLOWED_VOICES)[number];

export interface FixedVoicePieceSpec {
  categoria: 'horario_bloque' | 'frase_sistema';
  clave: string;
  texto: string;
}

export const FIXED_VOICE_PIECES: FixedVoicePieceSpec[] = [
  {
    categoria: 'horario_bloque',
    clave: '07_09',
    texto: 'Te recuerdo que tienes clases de siete a nueve de la mañana.',
  },
  {
    categoria: 'horario_bloque',
    clave: '09_11',
    texto: 'Te recuerdo que tienes clases de nueve a once de la mañana.',
  },
  {
    categoria: 'horario_bloque',
    clave: '11_13',
    texto: 'Te recuerdo que tienes clases de once de la mañana a una de la tarde.',
  },
  {
    categoria: 'horario_bloque',
    clave: '14_16',
    texto: 'Te recuerdo que tienes clases de dos a cuatro de la tarde.',
  },
  {
    categoria: 'horario_bloque',
    clave: '16_18',
    texto: 'Te recuerdo que tienes clases de cuatro a seis de la tarde.',
  },
  {
    categoria: 'horario_bloque',
    clave: '18_20',
    texto: 'Te recuerdo que tienes clases de seis a ocho de la noche.',
  },
  {
    categoria: 'horario_bloque',
    clave: '20_22',
    texto: 'Te recuerdo que tienes clases de ocho a diez de la noche.',
  },
  {
    categoria: 'frase_sistema',
    clave: 'siguiente_clase',
    texto: 'Tu siguiente clase es.',
  },
  {
    categoria: 'frase_sistema',
    clave: 'en_15_min',
    texto: 'Atención, tu próxima clase empieza en quince minutos.',
  },
  {
    categoria: 'frase_sistema',
    clave: 'tarea_habilitada',
    texto: 'Oye, se ha habilitado una nueva tarea para subir.',
  },
  {
    categoria: 'frase_sistema',
    clave: 'tarea_pendiente',
    texto: 'Oye, tienes una tarea pendiente por entregar.',
  },
  {
    categoria: 'frase_sistema',
    clave: 'tarea_urgente',
    texto: 'Atención, una tarea vence muy pronto.',
  },
  {
    categoria: 'frase_sistema',
    clave: 'tarea_subir_ahora',
    texto: 'Súbela de una vez desde la aplicación.',
  },
];

export interface ModeloVozRow {
  id: string;
  nombre_visible: string;
  descripcion: string | null;
  activo: boolean;
  es_default: boolean;
  orden: number;
}

export interface PiezaFijaRow {
  id: string;
  voice_model_id: string;
  categoria: 'horario_bloque' | 'frase_sistema';
  clave: string;
  texto: string;
  audio_url: string;
  storage_path: string;
  mime_type: string;
  duration_ms: number | null;
  size_bytes: number;
  opus_url?: string | null;
  opus_path?: string | null;
  opus_size_bytes?: number | null;
}

export interface CatalogoCursoRow {
  curso_key: string;
  moodle_course_id: string | null;
  nombre_oficial: string;
  texto_locucion: string;
  docente_ref: string | null;
  aliases: string[];
}

export interface CursoAudioRow {
  id: string;
  curso_key: string;
  voice_model_id: string;
  texto_usado: string;
  audio_url: string;
  storage_path: string;
  mime_type: string;
  duration_ms: number | null;
  size_bytes: number;
  opus_url?: string | null;
  opus_path?: string | null;
  opus_size_bytes?: number | null;
}

export interface SalonAudioRow {
  id: string;
  salon_key: string;
  salon_label: string;
  pabellon: string;
  numero: string;
  voice_model_id: string;
  texto_usado: string;
  audio_url: string;
  storage_path: string;
  mime_type: string;
  duration_ms: number | null;
  size_bytes: number;
  opus_url?: string | null;
  opus_path?: string | null;
  opus_size_bytes?: number | null;
}

export function normalizeCourseKey(rawName: string): string {
  const key = rawName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return key || 'curso';
}

export function buildCourseSpeechText(nombreOficial: string): string {
  const cleaned = nombreOficial
    .trim()
    .replace(/\bVI\b/g, 'seis')
    .replace(/\bIV\b/g, 'cuatro')
    .replace(/\bIII\b/g, 'tres')
    .replace(/\bII\b/g, 'dos')
    .replace(/\bV\b/g, 'cinco')
    .replace(/\bI\b/g, 'uno')
    .replace(/\s+/g, ' ');
  return `La clase es de ${cleaned}.`;
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function safeUnlink(filePath: string): Promise<void> {
  await unlink(filePath).catch(() => {});
}

export async function probeDurationMs(filePath: string): Promise<number | null> {
  const proc = Bun.spawn(
    [
      'ffprobe',
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'default=noprint_wrappers=1:nokey=1',
      filePath,
    ],
    { stdout: 'pipe', stderr: 'pipe' },
  );

  const [exitCode, stdout] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
  ]);

  if (exitCode !== 0) return null;
  const seconds = Number.parseFloat(stdout.trim());
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return Math.round(seconds * 1000);
}

async function runFfmpegEncode(
  rawPath: string,
  outPath: string,
  withSilenceTrim: boolean,
): Promise<boolean> {
  const args = ['ffmpeg', '-y', '-i', rawPath];
  if (withSilenceTrim) {
    args.push(
      '-af',
      'silenceremove=start_periods=1:start_silence=0.05:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_silence=0.05:start_threshold=-45dB,areverse',
    );
  }
  args.push(
    '-ac',
    '1',
    '-ar',
    '24000',
    '-c:a',
    'libmp3lame',
    '-b:a',
    '48k',
    '-map_metadata',
    '-1',
    outPath,
  );

  const proc = Bun.spawn(args, { stdout: 'pipe', stderr: 'pipe' });
  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    const errText = await new Response(proc.stderr).text();
    console.warn(`[ffmpeg] exit=${exitCode}:`, errText.slice(-300));
    return false;
  }

  const outFile = Bun.file(outPath);
  return (await outFile.exists()) && outFile.size > 800;
}

export async function optimizeAudioWithFfmpeg(
  rawPath: string,
  outPath: string,
): Promise<{ bytes: Uint8Array; durationMs: number | null }> {
  let ok = await runFfmpegEncode(rawPath, outPath, true);
  if (!ok) {
    ok = await runFfmpegEncode(rawPath, outPath, false);
  }
  if (!ok) {
    throw new Error(`ffmpeg no pudo optimizar el audio generado desde ${rawPath}`);
  }

  const [bytes, durationMs] = await Promise.all([
    Bun.file(outPath).bytes(),
    probeDurationMs(outPath),
  ]);
  return { bytes, durationMs };
}

export function getExpectedDurationRange(texto: string): { minMs: number; maxMs: number } {
  const len = texto.trim().length;
  return {
    minMs: Math.max(650, Math.round(len * 28)),
    maxMs: Math.max(2400, Math.round(len * 95 + 650)),
  };
}

export function isAudioAnomalous(
  texto: string,
  durationMs: number | null,
  sizeBytes?: number,
): { anomalous: boolean; reason?: string } {
  if (sizeBytes !== undefined && sizeBytes < 4000) {
    return { anomalous: true, reason: `archivo demasiado pequeño (${sizeBytes} bytes)` };
  }
  const { minMs, maxMs } = getExpectedDurationRange(texto);
  if (durationMs === null || durationMs < minMs || durationMs > maxMs) {
    return {
      anomalous: true,
      reason: `duración ${durationMs ?? 'null'}ms fuera de rango esperado [${minMs}..${maxMs}ms] para ${texto.trim().length} chars`,
    };
  }
  return { anomalous: false };
}

async function trimTrailingBabbleIfDetected(
  optPath: string,
  trimmedPath: string,
  texto: string,
): Promise<{ bytes: Uint8Array; durationMs: number | null } | null> {
  const proc = Bun.spawn(
    ['ffmpeg', '-i', optPath, '-af', 'silencedetect=n=-35dB:d=0.45', '-f', 'null', '-'],
    { stdout: 'pipe', stderr: 'pipe' },
  );
  await proc.exited;
  const stderr = await new Response(proc.stderr).text();

  const { minMs, maxMs } = getExpectedDurationRange(texto);
  const minCutMs = Math.max(900, minMs);

  let pendingStartMs: number | null = null;
  let chosenCutStartMs: number | null = null;

  for (const line of stderr.split('\n')) {
    const startMatch = line.match(/silence_start:\s*([0-9.]+)/);
    if (startMatch?.[1]) {
      pendingStartMs = Math.round(Number.parseFloat(startMatch[1]) * 1000);
      continue;
    }

    const durMatch = line.match(/silence_duration:\s*([0-9.]+)/);
    if (durMatch?.[1] && pendingStartMs !== null) {
      const silenceDurMs = Math.round(Number.parseFloat(durMatch[1]) * 1000);
      if (pendingStartMs >= minCutMs && pendingStartMs <= maxMs && silenceDurMs >= 450) {
        chosenCutStartMs = pendingStartMs;
        break;
      }
      pendingStartMs = null;
    }
  }

  if (chosenCutStartMs === null) {
    return null;
  }

  const cutSec = Math.min((chosenCutStartMs + 80) / 1000, maxMs / 1000);
  const fadeStart = Math.max(0, cutSec - 0.04).toFixed(3);

  const trimProc = Bun.spawn(
    [
      'ffmpeg',
      '-y',
      '-i',
      optPath,
      '-t',
      cutSec.toFixed(3),
      '-af',
      `afade=t=out:st=${fadeStart}:d=0.04`,
      '-ac',
      '1',
      '-ar',
      '24000',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '48k',
      '-map_metadata',
      '-1',
      trimmedPath,
    ],
    { stdout: 'pipe', stderr: 'pipe' },
  );

  const trimExit = await trimProc.exited;
  if (trimExit !== 0) return null;

  const outFile = Bun.file(trimmedPath);
  if (!(await outFile.exists()) || outFile.size < 4000) return null;

  const [bytes, durationMs] = await Promise.all([
    outFile.bytes(),
    probeDurationMs(trimmedPath),
  ]);

  return { bytes, durationMs };
}

export async function synthesizeWithVozCli(
  texto: string,
  voiceId: string,
  options?: { maxAttempts?: number; retryDelayMs?: number },
): Promise<{ bytes: Uint8Array; durationMs: number | null }> {
  const maxAttempts = options?.maxAttempts ?? 5;
  const retryDelayMs = options?.retryDelayMs ?? 4000;
  const uid = randomUUID();
  const rawPath = join(tmpdir(), `uax-voz-raw-${uid}.mp3`);
  const optPath = join(tmpdir(), `uax-voz-opt-${uid}.mp3`);
  const trimmedPath = join(tmpdir(), `uax-voz-trim-${uid}.mp3`);

  try {
    let lastError = 'Error desconocido consultando voz.skrifna.uk/models/tts';

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      await Promise.all([safeUnlink(rawPath), safeUnlink(optPath), safeUnlink(trimmedPath)]);

      const res = await fetch(VOZ_TTS_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ v: voiceId, msg: texto }),
        signal: AbortSignal.timeout(45_000),
      });

      if (!res.ok) {
        throw new Error(`voz.skrifna.uk HTTP ${res.status} (${voiceId})`);
      }

      const data = (await res.json().catch(() => null)) as {
        audio?: string;
        texto?: string;
        error?: string;
      } | null;

      if (!data || data.error || !data.audio || !/^https?:\/\//i.test(data.audio)) {
        throw new Error(
          `voz.skrifna.uk respuesta inválida (${voiceId}): ${data?.error ?? JSON.stringify(data).slice(0, 200)}`,
        );
      }

      const audioRes = await fetch(data.audio, { signal: AbortSignal.timeout(45_000) });
      if (!audioRes.ok) {
        throw new Error(`Descarga de audio falló HTTP ${audioRes.status} (${voiceId})`);
      }

      const rawBytes = new Uint8Array(await audioRes.arrayBuffer());
      if (rawBytes.byteLength <= 1000) {
        throw new Error(`Audio descargado demasiado pequeño (${rawBytes.byteLength} bytes)`);
      }

      await Bun.write(rawPath, rawBytes);

      const result = await optimizeAudioWithFfmpeg(rawPath, optPath);
      const check = isAudioAnomalous(texto, result.durationMs, result.bytes.byteLength);
      if (!check.anomalous) {
        return result;
      }

      const { maxMs } = getExpectedDurationRange(texto);
      if (result.durationMs !== null && result.durationMs > maxMs) {
        const trimmed = await trimTrailingBabbleIfDetected(optPath, trimmedPath, texto);
        if (trimmed) {
          const trimCheck = isAudioAnomalous(texto, trimmed.durationMs, trimmed.bytes.byteLength);
          if (!trimCheck.anomalous) {
            console.log(
              `[voz-trim] recorte limpio de balbuceo final (${voiceId}): ${result.durationMs}ms -> ${trimmed.durationMs}ms`,
            );
            return trimmed;
          }
        }
      }

      lastError = `audio anómalo en intento ${attempt}/${maxAttempts} (${voiceId}): ${check.reason}`;
      console.warn(`[voz-guard] ${lastError}`);

      if (attempt < maxAttempts) {
        await waitMs(retryDelayMs);
      }
    }

    throw new Error(lastError);
  } finally {
    await Promise.all([safeUnlink(rawPath), safeUnlink(optPath), safeUnlink(trimmedPath)]);
  }
}

export async function concatenateAudioBuffers(
  buffers: Uint8Array[],
  outputPath: string,
  pauseMs = 180,
): Promise<{ sizeBytes: number; durationMs: number | null }> {
  if (buffers.length === 0) {
    throw new Error('Se requiere al menos un buffer de audio para concatenar');
  }

  const uid = randomUUID();
  const tempInputs: string[] = [];

  try {
    const args: string[] = ['ffmpeg', '-y'];
    for (let i = 0; i < buffers.length; i++) {
      const p = join(tmpdir(), `uax-concat-${uid}-${i}.mp3`);
      await Bun.write(p, buffers[i]!);
      tempInputs.push(p);
      args.push('-i', p);
    }

    const filterParts: string[] = [];
    const concatStreams: string[] = [];
    const pauseSec = Math.max(0.02, pauseMs / 1000).toFixed(3);

    for (let i = 0; i < buffers.length; i++) {
      filterParts.push(`[${i}:a]aresample=24000,aformat=sample_fmts=fltp:channel_layouts=mono[a${i}]`);
      concatStreams.push(`[a${i}]`);
      if (i < buffers.length - 1) {
        filterParts.push(`anullsrc=r=24000:cl=mono:d=${pauseSec}[sil${i}]`);
        concatStreams.push(`[sil${i}]`);
      }
    }

    filterParts.push(`${concatStreams.join('')}concat=n=${concatStreams.length}:v=0:a=1[out]`);

    args.push(
      '-filter_complex',
      filterParts.join(';'),
      '-map',
      '[out]',
      '-ac',
      '1',
      '-ar',
      '24000',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '48k',
      '-map_metadata',
      '-1',
      outputPath,
    );

    const proc = Bun.spawn(args, { stdout: 'pipe', stderr: 'pipe' });
    const exitCode = await proc.exited;
    if (exitCode !== 0) {
      const err = await new Response(proc.stderr).text();
      throw new Error(`ffmpeg concat falló (exit=${exitCode}): ${err.slice(-300)}`);
    }

    const outFile = Bun.file(outputPath);
    if (!(await outFile.exists()) || outFile.size < 800) {
      throw new Error('El audio concatenado resultó vacío');
    }

    const durationMs = await probeDurationMs(outputPath);
    return { sizeBytes: outFile.size, durationMs };
  } finally {
    await Promise.all(tempInputs.map((p) => safeUnlink(p)));
  }
}

export async function generateAndStoreFixedPiece(params: {
  voiceId: string;
  categoria: 'horario_bloque' | 'frase_sistema';
  clave: string;
  texto: string;
  force?: boolean;
  heal?: boolean;
}): Promise<{ created: boolean; healed: boolean; row: PiezaFijaRow }> {
  const { voiceId, categoria, clave, texto, force = false, heal = false } = params;
  let wasDamaged = false;

  if (!force) {
    const existing = await query<PiezaFijaRow>(
      `SELECT id, voice_model_id, categoria, clave, texto, audio_url, storage_path, mime_type, duration_ms, size_bytes::int AS size_bytes
       FROM uax.voz_piezas_fijas
       WHERE voice_model_id = $1 AND categoria = $2 AND clave = $3
       LIMIT 1`,
      [voiceId, categoria, clave],
    );
    const current = existing.rows[0];
    if (current) {
      if (!heal) {
        return { created: false, healed: false, row: current };
      }
      const check = isAudioAnomalous(texto, current.duration_ms, Number(current.size_bytes));
      if (!check.anomalous) {
        return { created: false, healed: false, row: current };
      }
      wasDamaged = true;
      console.warn(`[voz-heal] ${voiceId} ${categoria}:${clave} dañado (${check.reason}); regenerando...`);
    }
  }

  const synth = await synthesizeWithVozCli(texto, voiceId);
  const subFolder = categoria === 'horario_bloque' ? 'horarios' : 'frases';
  const storagePath = `voces/${voiceId}/${subFolder}/${clave}.mp3`;

  const uploaded = await uploadFile({
    buffer: synth.bytes,
    storagePath,
    contentType: 'audio/mpeg',
    bucket: DEFAULT_BUCKET,
    upsert: true,
    cacheControl: '31536000',
  });

  const { rows } = await query<PiezaFijaRow>(
    `INSERT INTO uax.voz_piezas_fijas
      (voice_model_id, categoria, clave, texto, audio_url, storage_path, mime_type, duration_ms, size_bytes)
     VALUES ($1, $2, $3, $4, $5, $6, 'audio/mpeg', $7, $8)
     ON CONFLICT (voice_model_id, categoria, clave)
     DO UPDATE SET
       texto = EXCLUDED.texto,
       audio_url = EXCLUDED.audio_url,
       storage_path = EXCLUDED.storage_path,
       mime_type = EXCLUDED.mime_type,
       duration_ms = EXCLUDED.duration_ms,
       size_bytes = EXCLUDED.size_bytes
     RETURNING id, voice_model_id, categoria, clave, texto, audio_url, storage_path, mime_type, duration_ms, size_bytes::int AS size_bytes`,
    [voiceId, categoria, clave, texto, uploaded.publicUrl, uploaded.path, synth.durationMs, uploaded.sizeBytes],
  );

  return { created: true, healed: wasDamaged, row: rows[0]! };
}

export async function resolveCatalogCourse(input: {
  nombreCurso: string;
  moodleCourseId?: string;
  docenteRef?: string;
  textoLocucion?: string;
}): Promise<CatalogoCursoRow> {
  const cleanName = input.nombreCurso.trim();
  const candidateKey = normalizeCourseKey(cleanName);
  const moodleId = input.moodleCourseId?.trim() || null;

  const existing = await query<CatalogoCursoRow>(
    `SELECT curso_key, moodle_course_id, nombre_oficial, texto_locucion, docente_ref, aliases
     FROM uax.catalogo_cursos
     WHERE ($1::text IS NOT NULL AND moodle_course_id = $1)
        OR curso_key = $2
        OR LOWER(nombre_oficial) = LOWER($3)
        OR EXISTS (SELECT 1 FROM unnest(aliases) a WHERE LOWER(a) = LOWER($3))
     LIMIT 1`,
    [moodleId, candidateKey, cleanName],
  );

  if (existing.rows[0]) {
    return existing.rows[0];
  }

  const textoLocucion = input.textoLocucion?.trim() || buildCourseSpeechText(cleanName);
  const aliases = Array.from(new Set([cleanName, moodleId].filter((v): v is string => Boolean(v))));

  const { rows } = await query<CatalogoCursoRow>(
    `INSERT INTO uax.catalogo_cursos
      (curso_key, moodle_course_id, nombre_oficial, texto_locucion, docente_ref, aliases)
     VALUES ($1, $2, $3, $4, $5, $6::text[])
     ON CONFLICT (curso_key) DO UPDATE SET
       moodle_course_id = COALESCE(EXCLUDED.moodle_course_id, uax.catalogo_cursos.moodle_course_id),
       docente_ref = COALESCE(EXCLUDED.docente_ref, uax.catalogo_cursos.docente_ref)
     RETURNING curso_key, moodle_course_id, nombre_oficial, texto_locucion, docente_ref, aliases`,
    [candidateKey, moodleId, cleanName, textoLocucion, input.docenteRef?.trim() || null, aliases],
  );

  return rows[0]!;
}

export async function generateAndStoreCourseAudio(params: {
  voiceId: string;
  cursoKey: string;
  textoLocucion: string;
  force?: boolean;
  heal?: boolean;
}): Promise<{ created: boolean; healed: boolean; row: CursoAudioRow }> {
  const { voiceId, cursoKey, textoLocucion, force = false, heal = false } = params;
  let wasDamaged = false;

  if (!force) {
    const existing = await query<CursoAudioRow>(
      `SELECT id, curso_key, voice_model_id, texto_usado, audio_url, storage_path, mime_type,
              duration_ms, size_bytes::int AS size_bytes, opus_url, opus_path, opus_size_bytes::int AS opus_size_bytes
       FROM uax.voz_audios_cursos
       WHERE curso_key = $1 AND voice_model_id = $2
       LIMIT 1`,
      [cursoKey, voiceId],
    );
    const current = existing.rows[0];
    if (current) {
      if (!heal) {
        return { created: false, healed: false, row: current };
      }
      const check = isAudioAnomalous(textoLocucion, current.duration_ms, Number(current.size_bytes));
      if (!check.anomalous) {
        return { created: false, healed: false, row: current };
      }
      wasDamaged = true;
      console.warn(`[voz-heal] ${voiceId} curso:${cursoKey} dañado (${check.reason}); regenerando...`);
    }
  }

  const synth = await synthesizeWithVozCli(textoLocucion, voiceId);
  const storagePath = `voces/${voiceId}/cursos/${cursoKey}.mp3`;
  const opusPath = `voces/${voiceId}/opus/cursos/${cursoKey}.ogg`;

  const opusBytes = await transcodeBufferToOpus24k(synth.bytes);

  const [uploaded, uploadedOpus] = await Promise.all([
    uploadFile({
      buffer: synth.bytes,
      storagePath,
      contentType: 'audio/mpeg',
      bucket: DEFAULT_BUCKET,
      upsert: true,
      cacheControl: '31536000',
    }),
    uploadFile({
      buffer: opusBytes,
      storagePath: opusPath,
      contentType: 'audio/ogg',
      bucket: DEFAULT_BUCKET,
      upsert: true,
      cacheControl: '31536000',
    }),
  ]);

  const { rows } = await query<CursoAudioRow>(
    `INSERT INTO uax.voz_audios_cursos
      (curso_key, voice_model_id, texto_usado, audio_url, storage_path, mime_type, duration_ms, size_bytes, opus_url, opus_path, opus_size_bytes)
     VALUES ($1, $2, $3, $4, $5, 'audio/mpeg', $6, $7, $8, $9, $10)
     ON CONFLICT (curso_key, voice_model_id)
     DO UPDATE SET
       texto_usado = EXCLUDED.texto_usado,
       audio_url = EXCLUDED.audio_url,
       storage_path = EXCLUDED.storage_path,
       mime_type = EXCLUDED.mime_type,
       duration_ms = EXCLUDED.duration_ms,
       size_bytes = EXCLUDED.size_bytes,
       opus_url = EXCLUDED.opus_url,
       opus_path = EXCLUDED.opus_path,
       opus_size_bytes = EXCLUDED.opus_size_bytes
     RETURNING id, curso_key, voice_model_id, texto_usado, audio_url, storage_path, mime_type,
               duration_ms, size_bytes::int AS size_bytes, opus_url, opus_path, opus_size_bytes::int AS opus_size_bytes`,
    [
      cursoKey,
      voiceId,
      textoLocucion,
      uploaded.publicUrl,
      uploaded.path,
      synth.durationMs,
      uploaded.sizeBytes,
      uploadedOpus.publicUrl,
      uploadedOpus.path,
      uploadedOpus.sizeBytes,
    ],
  );

  globalCache.set(`audio-bytes:${uploadedOpus.publicUrl}`, opusBytes, 30 * 60 * 1000);
  return { created: true, healed: wasDamaged, row: rows[0]! };
}

export async function ensureCourseAndAudio(params: {
  voiceId: string;
  nombreCurso: string;
  moodleCourseId?: string;
  docenteRef?: string;
  textoLocucion?: string;
  force?: boolean;
}): Promise<{ created: boolean; course: CatalogoCursoRow; audio: CursoAudioRow }> {
  const course = await resolveCatalogCourse({
    nombreCurso: params.nombreCurso,
    moodleCourseId: params.moodleCourseId,
    docenteRef: params.docenteRef,
    textoLocucion: params.textoLocucion,
  });

  const { created, row } = await generateAndStoreCourseAudio({
    voiceId: params.voiceId,
    cursoKey: course.curso_key,
    textoLocucion: course.texto_locucion,
    force: params.force,
  });

  return { created, course, audio: row };
}

export async function transcodeBufferToOpus24k(inputBuffer: Uint8Array): Promise<Uint8Array> {
  const uid = randomUUID();
  const inPath = join(tmpdir(), `uax-in-${uid}.mp3`);
  const outPath = join(tmpdir(), `uax-out-${uid}.ogg`);

  try {
    await Bun.write(inPath, inputBuffer);
    const proc = Bun.spawn(
      [
        'ffmpeg',
        '-y',
        '-i',
        inPath,
        '-ac',
        '1',
        '-ar',
        '24000',
        '-c:a',
        'libopus',
        '-b:a',
        '24k',
        '-application',
        'voip',
        '-vbr',
        'on',
        '-map_metadata',
        '-1',
        '-f',
        'ogg',
        outPath,
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    );

    const exitCode = await proc.exited;
    if (exitCode !== 0) {
      const err = await new Response(proc.stderr).text();
      throw new Error(`ffmpeg opus falló (exit=${exitCode}): ${err.slice(-260)}`);
    }

    const outFile = Bun.file(outPath);
    if (!(await outFile.exists()) || outFile.size < 400) {
      throw new Error('El archivo Opus generado resultó vacío');
    }
    return await outFile.bytes();
  } finally {
    await Promise.all([safeUnlink(inPath), safeUnlink(outPath)]);
  }
}

export async function fetchAudioBytesCached(url: string): Promise<Uint8Array> {
  const { value } = await globalCache.getOrFetch(
    `audio-bytes:${url}`,
    30 * 60 * 1000,
    async () => {
      const res = await fetch(url, { signal: AbortSignal.timeout(25_000) });
      if (!res.ok) {
        throw new Error(`Error descargando audio ${url}: HTTP ${res.status}`);
      }
      return new Uint8Array(await res.arrayBuffer());
    },
    { staleWhileRevalidateMs: 60 * 60 * 1000 },
  );
  return value;
}

export async function ensureOpusForPiece(piece: PiezaFijaRow, force = false): Promise<PiezaFijaRow> {
  if (!force && piece.opus_url && piece.opus_size_bytes && piece.opus_size_bytes > 400) {
    return piece;
  }

  const mp3Bytes = await fetchAudioBytesCached(piece.audio_url);
  const opusBytes = await transcodeBufferToOpus24k(mp3Bytes);
  const subFolder = piece.categoria === 'horario_bloque' ? 'horarios' : 'frases';
  const opusPath = `voces/${piece.voice_model_id}/opus/${subFolder}/${piece.clave}.ogg`;

  const uploaded = await uploadFile({
    buffer: opusBytes,
    storagePath: opusPath,
    contentType: 'audio/ogg',
    bucket: DEFAULT_BUCKET,
    upsert: true,
    cacheControl: '31536000',
  });

  const { rows } = await query<PiezaFijaRow>(
    `UPDATE uax.voz_piezas_fijas
     SET opus_url = $2,
         opus_path = $3,
         opus_size_bytes = $4
     WHERE id = $1
     RETURNING id, voice_model_id, categoria, clave, texto, audio_url, storage_path, mime_type,
               duration_ms, size_bytes::int AS size_bytes, opus_url, opus_path, opus_size_bytes::int AS opus_size_bytes`,
    [piece.id, uploaded.publicUrl, uploaded.path, uploaded.sizeBytes],
  );

  globalCache.set(`audio-bytes:${uploaded.publicUrl}`, opusBytes, 30 * 60 * 1000);
  return rows[0]!;
}

export async function ensureOpusForCourse(audio: CursoAudioRow, force = false): Promise<CursoAudioRow> {
  if (!force && audio.opus_url && audio.opus_size_bytes && audio.opus_size_bytes > 400) {
    return audio;
  }

  const mp3Bytes = await fetchAudioBytesCached(audio.audio_url);
  const opusBytes = await transcodeBufferToOpus24k(mp3Bytes);
  const opusPath = `voces/${audio.voice_model_id}/opus/cursos/${audio.curso_key}.ogg`;

  const uploaded = await uploadFile({
    buffer: opusBytes,
    storagePath: opusPath,
    contentType: 'audio/ogg',
    bucket: DEFAULT_BUCKET,
    upsert: true,
    cacheControl: '31536000',
  });

  const { rows } = await query<CursoAudioRow>(
    `UPDATE uax.voz_audios_cursos
     SET opus_url = $2,
         opus_path = $3,
         opus_size_bytes = $4
     WHERE id = $1
     RETURNING id, curso_key, voice_model_id, texto_usado, audio_url, storage_path, mime_type,
               duration_ms, size_bytes::int AS size_bytes, opus_url, opus_path, opus_size_bytes::int AS opus_size_bytes`,
    [audio.id, uploaded.publicUrl, uploaded.path, uploaded.sizeBytes],
  );

  globalCache.set(`audio-bytes:${uploaded.publicUrl}`, opusBytes, 30 * 60 * 1000);
  return rows[0]!;
}

export async function generateAndStoreSalonAudio(params: {
  voiceId: string;
  salonLabel: string;
  force?: boolean;
  heal?: boolean;
}): Promise<{ created: boolean; healed: boolean; row: SalonAudioRow }> {
  const { voiceId, force = false, heal = false } = params;
  const pure = purifyRoom(params.salonLabel);
  if (!pure.salonKey || !pure.room) {
    throw new Error(`Salón inválido: "${params.salonLabel}"`);
  }

  const salonKey = pure.salonKey;
  const salonLabel = pure.room;
  const pabellon = pure.pabellon || 'A';
  const numero = pure.numero || salonLabel;
  const textoUsado = formatRoomSpeechText(salonLabel);
  let wasDamaged = false;

  if (!force) {
    const existing = await query<SalonAudioRow>(
      `SELECT id, salon_key, salon_label, pabellon, numero, voice_model_id, texto_usado,
              audio_url, storage_path, mime_type, duration_ms, size_bytes::int AS size_bytes,
              opus_url, opus_path, opus_size_bytes::int AS opus_size_bytes
       FROM uax.voz_audios_salones
       WHERE salon_key = $1 AND voice_model_id = $2
       LIMIT 1`,
      [salonKey, voiceId],
    );
    const current = existing.rows[0];
    if (current) {
      if (!heal) {
        return { created: false, healed: false, row: current };
      }
      const check = isAudioAnomalous(textoUsado, current.duration_ms, Number(current.size_bytes));
      if (!check.anomalous) {
        return { created: false, healed: false, row: current };
      }
      wasDamaged = true;
      console.warn(`[voz-heal] ${voiceId} salon:${salonKey} dañado (${check.reason}); regenerando...`);
    }
  }

  const synth = await synthesizeWithVozCli(textoUsado, voiceId);
  const storagePath = `voces/${voiceId}/salones/${salonKey}.mp3`;
  const opusPath = `voces/${voiceId}/opus/salones/${salonKey}.ogg`;
  const opusBytes = await transcodeBufferToOpus24k(synth.bytes);

  const [uploaded, uploadedOpus] = await Promise.all([
    uploadFile({
      buffer: synth.bytes,
      storagePath,
      contentType: 'audio/mpeg',
      bucket: DEFAULT_BUCKET,
      upsert: true,
      cacheControl: '31536000',
    }),
    uploadFile({
      buffer: opusBytes,
      storagePath: opusPath,
      contentType: 'audio/ogg',
      bucket: DEFAULT_BUCKET,
      upsert: true,
      cacheControl: '31536000',
    }),
  ]);

  const { rows } = await query<SalonAudioRow>(
    `INSERT INTO uax.voz_audios_salones
      (salon_key, salon_label, pabellon, numero, voice_model_id, texto_usado, audio_url, storage_path, mime_type, duration_ms, size_bytes, opus_url, opus_path, opus_size_bytes)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'audio/mpeg', $9, $10, $11, $12, $13)
     ON CONFLICT (salon_key, voice_model_id)
     DO UPDATE SET
       salon_label = EXCLUDED.salon_label,
       pabellon = EXCLUDED.pabellon,
       numero = EXCLUDED.numero,
       texto_usado = EXCLUDED.texto_usado,
       audio_url = EXCLUDED.audio_url,
       storage_path = EXCLUDED.storage_path,
       mime_type = EXCLUDED.mime_type,
       duration_ms = EXCLUDED.duration_ms,
       size_bytes = EXCLUDED.size_bytes,
       opus_url = EXCLUDED.opus_url,
       opus_path = EXCLUDED.opus_path,
       opus_size_bytes = EXCLUDED.opus_size_bytes
     RETURNING id, salon_key, salon_label, pabellon, numero, voice_model_id, texto_usado,
               audio_url, storage_path, mime_type, duration_ms, size_bytes::int AS size_bytes,
               opus_url, opus_path, opus_size_bytes::int AS opus_size_bytes`,
    [
      salonKey,
      salonLabel,
      pabellon,
      numero,
      voiceId,
      textoUsado,
      uploaded.publicUrl,
      uploaded.path,
      synth.durationMs,
      uploaded.sizeBytes,
      uploadedOpus.publicUrl,
      uploadedOpus.path,
      uploadedOpus.sizeBytes,
    ],
  );

  globalCache.set(`audio-bytes:${uploadedOpus.publicUrl}`, opusBytes, 30 * 60 * 1000);
  return { created: true, healed: wasDamaged, row: rows[0]! };
}

export async function ensureOpusForSalon(salon: SalonAudioRow, force = false): Promise<SalonAudioRow> {
  if (!force && salon.opus_url && salon.opus_size_bytes && salon.opus_size_bytes > 400) {
    return salon;
  }

  const mp3Bytes = await fetchAudioBytesCached(salon.audio_url);
  const opusBytes = await transcodeBufferToOpus24k(mp3Bytes);
  const opusPath = `voces/${salon.voice_model_id}/opus/salones/${salon.salon_key}.ogg`;

  const uploaded = await uploadFile({
    buffer: opusBytes,
    storagePath: opusPath,
    contentType: 'audio/ogg',
    bucket: DEFAULT_BUCKET,
    upsert: true,
    cacheControl: '31536000',
  });

  const { rows } = await query<SalonAudioRow>(
    `UPDATE uax.voz_audios_salones
     SET opus_url = $2,
         opus_path = $3,
         opus_size_bytes = $4
     WHERE id = $1
     RETURNING id, salon_key, salon_label, pabellon, numero, voice_model_id, texto_usado,
               audio_url, storage_path, mime_type, duration_ms, size_bytes::int AS size_bytes,
               opus_url, opus_path, opus_size_bytes::int AS opus_size_bytes`,
    [salon.id, uploaded.publicUrl, uploaded.path, uploaded.sizeBytes],
  );

  globalCache.set(`audio-bytes:${uploaded.publicUrl}`, opusBytes, 30 * 60 * 1000);
  return rows[0]!;
}

// ============================================================
// CAPTURA AUTOMÁTICA DE CURSOS Y AUDIO COMPUESTO PARA PUSH FCM
// ============================================================
export type TaskAlertKind = 'task_new' | 'task_due_24h' | 'task_due_3h';

interface AvisoCompuestoRow {
  audio_url: string;
  storage_path: string;
  size_bytes: number;
  duration_ms: number | null;
}

const ALERT_INTRO_CLAVE: Record<TaskAlertKind, string> = {
  task_new: 'tarea_habilitada',
  task_due_24h: 'tarea_pendiente',
  task_due_3h: 'tarea_urgente',
};

const capturedCourseKeys = new Set<string>();
let courseCaptureChain: Promise<void> = Promise.resolve();

/**
 * Registra cursos nuevos en uax.catalogo_cursos y genera su audio en segundo plano
 * (si aún no existe para voiceId) sin bloquear la respuesta de /api/v1/aula/cursos.
 */
export function captureCoursesIntoVoiceBank(
  courses: Array<{ nombre: string; moodleCourseId?: string; docente?: string }>,
  voiceId = 'kumanta',
): void {
  if (process.env.NODE_ENV === 'test' || courses.length === 0) return;

  const pending: Array<{ nombre: string; moodleCourseId?: string; docente?: string; cursoKey: string }> = [];
  for (const c of courses) {
    const clean = String(c.nombre || '').trim();
    if (!clean) continue;
    const cursoKey = normalizeCourseKey(clean);
    const cacheTag = `${cursoKey}:${voiceId}`;
    if (capturedCourseKeys.has(cacheTag)) continue;
    capturedCourseKeys.add(cacheTag);
    pending.push({ nombre: clean, moodleCourseId: c.moodleCourseId, docente: c.docente, cursoKey });
  }

  if (pending.length === 0) return;

  courseCaptureChain = courseCaptureChain
    .then(async () => {
      for (const item of pending) {
        try {
          await ensureCourseAndAudio({
            voiceId,
            nombreCurso: item.nombre,
            moodleCourseId: item.moodleCourseId,
            docenteRef: item.docente,
          });
        } catch (err) {
          // Permitir reintento futuro si falló temporalmente
          capturedCourseKeys.delete(`${item.cursoKey}:${voiceId}`);
          console.warn(
            `[voz-capture] No se pudo capturar audio para curso "${item.nombre}":`,
            err instanceof Error ? err.message : String(err),
          );
        }
      }
    })
    .catch(() => {});
}

export async function stitchMp3BuffersWithFfmpeg(
  buffers: Uint8Array[],
  pauseMs = 140,
): Promise<{ bytes: Uint8Array; durationMs: number | null }> {
  const outPath = join(tmpdir(), `uax-alert-${randomUUID()}.mp3`);
  try {
    const { durationMs } = await concatenateAudioBuffers(buffers, outPath, pauseMs);
    const bytes = await Bun.file(outPath).bytes();
    return { bytes, durationMs };
  } finally {
    await safeUnlink(outPath);
  }
}

async function getOrGenerateAlertPiece(
  voiceId: string,
  clave: string,
): Promise<PiezaFijaRow | null> {
  const existing = await query<PiezaFijaRow>(
    `SELECT id, voice_model_id, categoria, clave, texto, audio_url, storage_path, mime_type, duration_ms, size_bytes::int AS size_bytes
     FROM uax.voz_piezas_fijas
     WHERE voice_model_id = $1 AND categoria = 'frase_sistema' AND clave = $2
     LIMIT 1`,
    [voiceId, clave],
  );
  if (existing.rows[0]) return existing.rows[0];

  const spec = FIXED_VOICE_PIECES.find((p) => p.categoria === 'frase_sistema' && p.clave === clave);
  if (!spec) return null;

  try {
    const { row } = await generateAndStoreFixedPiece({
      voiceId,
      categoria: 'frase_sistema',
      clave,
      texto: spec.texto,
    });
    return row;
  } catch (err) {
    console.warn(
      `[voz-aviso] No se pudo sintetizar pieza "${clave}" (${voiceId}):`,
      err instanceof Error ? err.message : String(err),
    );
    return null;
  }
}

/**
 * Resuelve o compone (una sola vez por curso/alerta/voz) el MP3 único que reproducirá el celular
 * al recibir el push FCM: [Frase fija] + [Curso capturado] + [Súbela ahora], sin mencionar títulos.
 */
export async function resolveTaskAlertAudio(params: {
  voiceId?: string;
  alertKind: TaskAlertKind;
  courseName: string;
  moodleCourseId?: string;
}): Promise<{
  audioUrl: string;
  audioUrls: string[];
  cursoKey: string;
  voiceId: string;
  hasCourseAudio: boolean;
  cached: boolean;
}> {
  const voiceId = ALLOWED_VOICES.includes(params.voiceId as AllowedVoiceId)
    ? (params.voiceId as AllowedVoiceId)
    : 'kumanta';

  const catalog = await resolveCatalogCourse({
    nombreCurso: params.courseName,
    moodleCourseId: params.moodleCourseId,
  });
  const cursoKey = catalog.curso_key;

  // 1. Caché persistente en PostgreSQL + Supabase Storage
  const existingComposite = await query<AvisoCompuestoRow>(
    `SELECT audio_url, storage_path, size_bytes::int AS size_bytes, duration_ms
     FROM uax.voz_avisos_compuestos
     WHERE voice_model_id = $1 AND alert_kind = $2 AND curso_key = $3
     LIMIT 1`,
    [voiceId, params.alertKind, cursoKey],
  );
  if (existingComposite.rows[0]?.audio_url) {
    return {
      audioUrl: existingComposite.rows[0].audio_url,
      audioUrls: [existingComposite.rows[0].audio_url],
      cursoKey,
      voiceId,
      hasCourseAudio: true,
      cached: true,
    };
  }

  // 2. Obtener piezas fijas y audio del curso en paralelo
  const introClave = ALERT_INTRO_CLAVE[params.alertKind] || 'tarea_pendiente';
  const [introPiece, outroPiece, courseAudioRes] = await Promise.all([
    getOrGenerateAlertPiece(voiceId, introClave),
    getOrGenerateAlertPiece(voiceId, 'tarea_subir_ahora'),
    query<CursoAudioRow>(
      `SELECT id, curso_key, voice_model_id, texto_usado, audio_url, storage_path, mime_type, duration_ms, size_bytes::int AS size_bytes
       FROM uax.voz_audios_cursos
       WHERE curso_key = $1 AND voice_model_id = $2
       LIMIT 1`,
      [cursoKey, voiceId],
    ),
  ]);

  let courseAudio = courseAudioRes.rows[0] ?? null;
  if (!courseAudio) {
    // Disparar captura en segundo plano para futuros avisos sin retrasar este push
    captureCoursesIntoVoiceBank(
      [{ nombre: catalog.nombre_oficial, moodleCourseId: catalog.moodle_course_id ?? undefined }],
      voiceId,
    );
  }

  const audioUrls = [introPiece?.audio_url, courseAudio?.audio_url, outroPiece?.audio_url].filter(
    (u): u is string => Boolean(u),
  );

  if (audioUrls.length === 0) {
    return {
      audioUrl: '',
      audioUrls: [],
      cursoKey,
      voiceId,
      hasCourseAudio: false,
      cached: false,
    };
  }

  // 3. Unir buffers MP3 localmente con ffmpeg para enviar un único archivo ultra ligero
  try {
    const buffers = await Promise.all(audioUrls.map((u) => fetchAudioBytesCached(u)));
    const stitched = await stitchMp3BuffersWithFfmpeg(buffers, 140);
    const hasCourseAudio = Boolean(courseAudio?.audio_url);
    const storagePath = hasCourseAudio
      ? `voces/${voiceId}/avisos/${params.alertKind}_${cursoKey}.mp3`
      : `voces/${voiceId}/avisos/${params.alertKind}__generic.mp3`;

    const uploaded = await uploadFile({
      buffer: stitched.bytes,
      storagePath,
      contentType: 'audio/mpeg',
      bucket: DEFAULT_BUCKET,
      upsert: true,
      cacheControl: '31536000',
    });

    if (hasCourseAudio) {
      await query(
        `INSERT INTO uax.voz_avisos_compuestos
          (voice_model_id, alert_kind, curso_key, audio_url, storage_path, size_bytes, duration_ms)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (voice_model_id, alert_kind, curso_key)
         DO UPDATE SET
           audio_url = EXCLUDED.audio_url,
           storage_path = EXCLUDED.storage_path,
           size_bytes = EXCLUDED.size_bytes,
           duration_ms = EXCLUDED.duration_ms`,
        [voiceId, params.alertKind, cursoKey, uploaded.publicUrl, uploaded.path, uploaded.sizeBytes, stitched.durationMs],
      );
    }

    return {
      audioUrl: uploaded.publicUrl,
      audioUrls,
      cursoKey,
      voiceId,
      hasCourseAudio,
      cached: false,
    };
  } catch (err) {
    console.warn(
      '[voz-aviso] Fallback a clip directo sin concatenar:',
      err instanceof Error ? err.message : String(err),
    );
    return {
      audioUrl: audioUrls[0] || '',
      audioUrls,
      cursoKey,
      voiceId,
      hasCourseAudio: Boolean(courseAudio?.audio_url),
      cached: false,
    };
  }
}
