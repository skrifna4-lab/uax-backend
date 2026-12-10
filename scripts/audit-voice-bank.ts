import { closeDb, query } from '../src/lib/db.ts';
import { deleteFiles } from '../src/lib/storage.ts';
import {
  ALLOWED_VOICES,
  type CatalogoCursoRow,
  type CursoAudioRow,
  FIXED_VOICE_PIECES,
  type PiezaFijaRow,
  isAudioAnomalous,
} from '../src/lib/voz.ts';

interface CliFlags {
  checkHttp: boolean;
  purgeDamaged: boolean;
}

function parseFlags(argv: string[]): CliFlags {
  return {
    checkHttp: argv.includes('--check-http'),
    purgeDamaged: argv.includes('--purge-damaged'),
  };
}

interface DamagedItem {
  table: 'voz_piezas_fijas' | 'voz_audios_cursos';
  id: string;
  voiceId: string;
  item: string;
  storagePath: string;
  audioUrl: string;
  durationMs: number | null;
  sizeBytes: number;
  reasons: string[];
}

async function checkUrlOk(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { method: 'HEAD' });
    return res.ok;
  } catch {
    return false;
  }
}

async function main() {
  const flags = parseFlags(process.argv.slice(2));

  try {
    const [fixedRes, coursesCatRes, courseAudiosRes] = await Promise.all([
      query<PiezaFijaRow>(
        `SELECT id, voice_model_id, categoria, clave, texto, audio_url, storage_path, mime_type, duration_ms, size_bytes::int AS size_bytes
         FROM uax.voz_piezas_fijas`,
      ),
      query<CatalogoCursoRow>(
        `SELECT curso_key, moodle_course_id, nombre_oficial, texto_locucion, docente_ref, aliases
         FROM uax.catalogo_cursos
         ORDER BY nombre_oficial ASC`,
      ),
      query<CursoAudioRow>(
        `SELECT id, curso_key, voice_model_id, texto_usado, audio_url, storage_path, mime_type, duration_ms, size_bytes::int AS size_bytes
         FROM uax.voz_audios_cursos`,
      ),
    ]);

    const fixedMap = new Map<string, PiezaFijaRow>();
    for (const r of fixedRes.rows) {
      fixedMap.set(`${r.voice_model_id}|${r.categoria}|${r.clave}`, r);
    }

    const courseAudioMap = new Map<string, CursoAudioRow>();
    for (const r of courseAudiosRes.rows) {
      courseAudioMap.set(`${r.voice_model_id}|${r.curso_key}`, r);
    }

    // Medians per item across voices
    const fixedMedians = new Map<string, number>();
    for (const spec of FIXED_VOICE_PIECES) {
      const durs = fixedRes.rows
        .filter((r) => r.categoria === spec.categoria && r.clave === spec.clave && r.duration_ms !== null)
        .map((r) => r.duration_ms as number)
        .sort((a, b) => a - b);
      if (durs.length > 0) fixedMedians.set(`${spec.categoria}:${spec.clave}`, durs[Math.floor(durs.length / 2)]!);
    }

    const courseMedians = new Map<string, number>();
    for (const c of coursesCatRes.rows) {
      const durs = courseAudiosRes.rows
        .filter((r) => r.curso_key === c.curso_key && r.duration_ms !== null)
        .map((r) => r.duration_ms as number)
        .sort((a, b) => a - b);
      if (durs.length > 0) courseMedians.set(c.curso_key, durs[Math.floor(durs.length / 2)]!);
    }

    const missing: Array<{ voiceId: string; item: string }> = [];
    const damaged: DamagedItem[] = [];
    let validCount = 0;

    for (const voiceId of ALLOWED_VOICES) {
      for (const spec of FIXED_VOICE_PIECES) {
        const key = `${voiceId}|${spec.categoria}|${spec.clave}`;
        const row = fixedMap.get(key);
        const label = `${spec.categoria}:${spec.clave}`;
        if (!row) {
          missing.push({ voiceId, item: label });
          continue;
        }

        const reasons: string[] = [];
        const guard = isAudioAnomalous(spec.texto, row.duration_ms, Number(row.size_bytes));
        if (guard.anomalous && guard.reason) reasons.push(guard.reason);

        const med = fixedMedians.get(label);
        if (med && row.duration_ms) {
          const ratio = row.duration_ms / med;
          if (ratio > 1.45 || ratio < 0.6) {
            reasons.push(`ratio=${ratio.toFixed(2)} vs mediana ${med}ms`);
          }
        }

        if (flags.checkHttp && !(await checkUrlOk(row.audio_url))) {
          reasons.push('HTTP HEAD != 200');
        }

        if (reasons.length > 0) {
          damaged.push({
            table: 'voz_piezas_fijas',
            id: row.id,
            voiceId,
            item: label,
            storagePath: row.storage_path,
            audioUrl: row.audio_url,
            durationMs: row.duration_ms,
            sizeBytes: Number(row.size_bytes),
            reasons,
          });
        } else {
          validCount++;
        }
      }

      for (const course of coursesCatRes.rows) {
        const key = `${voiceId}|${course.curso_key}`;
        const row = courseAudioMap.get(key);
        const label = `curso:${course.curso_key}`;
        if (!row) {
          missing.push({ voiceId, item: label });
          continue;
        }

        const reasons: string[] = [];
        const guard = isAudioAnomalous(course.texto_locucion, row.duration_ms, Number(row.size_bytes));
        if (guard.anomalous && guard.reason) reasons.push(guard.reason);

        const med = courseMedians.get(course.curso_key);
        if (med && row.duration_ms) {
          const ratio = row.duration_ms / med;
          if (ratio > 1.45 || ratio < 0.6) {
            reasons.push(`ratio=${ratio.toFixed(2)} vs mediana ${med}ms`);
          }
        }

        if (flags.checkHttp && !(await checkUrlOk(row.audio_url))) {
          reasons.push('HTTP HEAD != 200');
        }

        if (reasons.length > 0) {
          damaged.push({
            table: 'voz_audios_cursos',
            id: row.id,
            voiceId,
            item: label,
            storagePath: row.storage_path,
            audioUrl: row.audio_url,
            durationMs: row.duration_ms,
            sizeBytes: Number(row.size_bytes),
            reasons,
          });
        } else {
          validCount++;
        }
      }
    }

    if (flags.purgeDamaged && damaged.length > 0) {
      const storagePaths = damaged.map((d) => d.storagePath);
      await deleteFiles(storagePaths);
      for (const d of damaged) {
        await query(`DELETE FROM uax.${d.table} WHERE id = $1`, [d.id]);
      }
    }

    const totalExpected = ALLOWED_VOICES.length * (FIXED_VOICE_PIECES.length + coursesCatRes.rows.length);
    const report = {
      ok: missing.length === 0 && damaged.length === 0,
      totalExpected,
      valid: validCount,
      damagedCount: damaged.length,
      missingCount: missing.length,
      purgedDamaged: flags.purgeDamaged ? damaged.length : 0,
      damaged,
      missing,
    };

    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) {
      process.exitCode = 2;
    }
  } finally {
    await closeDb();
  }
}

main().catch((err) => {
  console.error('❌ Error en audit-voice-bank:', err);
  process.exit(1);
});
