import { closeDb, query } from '../src/lib/db.ts';
import { mapConcurrent } from '../src/lib/http-pool.ts';
import {
  type CursoAudioRow,
  type PiezaFijaRow,
  ensureOpusForCourse,
  ensureOpusForPiece,
} from '../src/lib/voz.ts';

async function main() {
  const force = process.argv.includes('--force');
  try {
    const piecesRes = await query<PiezaFijaRow>(
      `SELECT id, voice_model_id, categoria, clave, texto, audio_url, storage_path, mime_type,
              duration_ms, size_bytes::int AS size_bytes, opus_url, opus_path, opus_size_bytes::int AS opus_size_bytes
       FROM uax.voz_piezas_fijas
       ORDER BY voice_model_id, categoria, clave`,
    );

    const coursesRes = await query<CursoAudioRow>(
      `SELECT id, curso_key, voice_model_id, texto_usado, audio_url, storage_path, mime_type,
              duration_ms, size_bytes::int AS size_bytes, opus_url, opus_path, opus_size_bytes::int AS opus_size_bytes
       FROM uax.voz_audios_cursos
       ORDER BY voice_model_id, curso_key`,
    );

    console.log(
      `🗜️  Convirtiendo banco de voces a Ogg Opus 24kbps (${piecesRes.rows.length} piezas fijas + ${coursesRes.rows.length} cursos, force=${force})...`,
    );

    const piecesOut = await mapConcurrent(piecesRes.rows, 4, async (row) => {
      return ensureOpusForPiece(row, force);
    });

    const coursesOut = await mapConcurrent(coursesRes.rows, 4, async (row) => {
      return ensureOpusForCourse(row, force);
    });

    const byVoice = new Map<
      string,
      { clips: number; mp3Bytes: number; opusBytes: number }
    >();

    for (const p of piecesOut) {
      const entry = byVoice.get(p.voice_model_id) ?? { clips: 0, mp3Bytes: 0, opusBytes: 0 };
      entry.clips++;
      entry.mp3Bytes += Number(p.size_bytes || 0);
      entry.opusBytes += Number(p.opus_size_bytes || 0);
      byVoice.set(p.voice_model_id, entry);
    }

    for (const c of coursesOut) {
      const entry = byVoice.get(c.voice_model_id) ?? { clips: 0, mp3Bytes: 0, opusBytes: 0 };
      entry.clips++;
      entry.mp3Bytes += Number(c.size_bytes || 0);
      entry.opusBytes += Number(c.opus_size_bytes || 0);
      byVoice.set(c.voice_model_id, entry);
    }

    console.log('\n📊 Resumen Opus 24kbps por voz:');
    for (const [voiceId, stats] of byVoice.entries()) {
      const mp3Kb = (stats.mp3Bytes / 1024).toFixed(1);
      const opusKb = (stats.opusBytes / 1024).toFixed(1);
      const savedPct =
        stats.mp3Bytes > 0
          ? (((stats.mp3Bytes - stats.opusBytes) / stats.mp3Bytes) * 100).toFixed(1)
          : '0.0';
      console.log(
        `  - ${voiceId.padEnd(8)} | ${stats.clips} clips | MP3: ${mp3Kb} KB -> Opus: ${opusKb} KB (-${savedPct}%)`,
      );
    }
    console.log('✅ Paquete Opus generado y guardado en Supabase Storage (bucket uax).');
  } finally {
    await closeDb();
  }
}

main().catch((err) => {
  console.error('❌ Error generando Opus pack:', err);
  process.exit(1);
});
