import { closeDb, query } from '../src/lib/db.ts';
import {
  ALLOWED_VOICES,
  type CatalogoCursoRow,
  FIXED_VOICE_PIECES,
  generateAndStoreCourseAudio,
  generateAndStoreFixedPiece,
} from '../src/lib/voz.ts';

interface CliOptions {
  voiceFilter: string | null;
  only: 'fixed' | 'courses' | null;
  limit: number | null;
  force: boolean;
  heal: boolean;
  delayMs: number;
  batchSize: number;
  batchPauseMs: number;
  errorCooldownMs: number;
  maxConsecutiveErrors: number;
  waitUntilDone: boolean;
  pollCooldownMs: number;
}

function parseIntFlag(argv: string[], prefix: string, fallback: number): number {
  const found = argv.find((a) => a.startsWith(prefix));
  if (!found) return fallback;
  const n = Number.parseInt(found.slice(prefix.length), 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function parseArgs(argv: string[]): CliOptions {
  let voiceFilter: string | null = null;
  let only: 'fixed' | 'courses' | null = null;
  let limit: number | null = null;
  let force = false;
  let heal = false;
  let waitUntilDone = false;

  for (const arg of argv) {
    if (arg === '--force') {
      force = true;
    } else if (arg === '--heal') {
      heal = true;
    } else if (arg === '--wait-until-done') {
      waitUntilDone = true;
    } else if (arg.startsWith('--voice=')) {
      voiceFilter = arg.slice('--voice='.length).trim().toLowerCase();
    } else if (arg.startsWith('--only=')) {
      const val = arg.slice('--only='.length).trim().toLowerCase();
      if (val === 'fixed' || val === 'courses') only = val;
    } else if (arg.startsWith('--limit=')) {
      const n = Number.parseInt(arg.slice('--limit='.length), 10);
      if (Number.isFinite(n) && n > 0) limit = n;
    }
  }

  return {
    voiceFilter,
    only,
    limit,
    force,
    heal,
    delayMs: parseIntFlag(argv, '--delay=', 12000),
    batchSize: parseIntFlag(argv, '--batch-size=', 2),
    batchPauseMs: parseIntFlag(argv, '--batch-pause=', 45000),
    errorCooldownMs: parseIntFlag(argv, '--error-cooldown=', 30000),
    maxConsecutiveErrors: parseIntFlag(argv, '--max-consecutive-errors=', 2),
    waitUntilDone,
    pollCooldownMs: parseIntFlag(argv, '--poll-cooldown=', 180000),
  };
}

function nowStamp(): string {
  const d = new Date();
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runPass(opts: CliOptions, targetVoices: string[], passNumber: number) {
  const coursesRes = await query<CatalogoCursoRow>(
    `SELECT curso_key, moodle_course_id, nombre_oficial, texto_locucion, docente_ref, aliases
     FROM uax.catalogo_cursos
     ORDER BY nombre_oficial ASC`,
  );
  const courses = coursesRes.rows;

  const tasks: Array<() => Promise<{ generatedNow: boolean }>> = [];

  for (const voiceId of targetVoices) {
    if (opts.only !== 'courses') {
      for (const piece of FIXED_VOICE_PIECES) {
        tasks.push(async () => {
          const res = await generateAndStoreFixedPiece({
            voiceId,
            categoria: piece.categoria,
            clave: piece.clave,
            texto: piece.texto,
            force: opts.force,
            heal: opts.heal,
          });
          const kb = (Number(res.row.size_bytes) / 1024).toFixed(1);
          const dur = res.row.duration_ms ? `${res.row.duration_ms}ms` : 'n/a';
          const tag = res.healed ? 'HEALED   ' : res.created ? 'GENERATED' : 'SKIPPED  ';
          console.log(
            `  ${tag} | ${voiceId.padEnd(7)} | ${piece.categoria}:${piece.clave.padEnd(16)} | ${kb} KB | ${dur}`,
          );
          return { generatedNow: res.created };
        });
      }
    }

    if (opts.only !== 'fixed') {
      for (const course of courses) {
        tasks.push(async () => {
          const res = await generateAndStoreCourseAudio({
            voiceId,
            cursoKey: course.curso_key,
            textoLocucion: course.texto_locucion,
            force: opts.force,
            heal: opts.heal,
          });
          const kb = (Number(res.row.size_bytes) / 1024).toFixed(1);
          const dur = res.row.duration_ms ? `${res.row.duration_ms}ms` : 'n/a';
          const tag = res.healed ? 'HEALED   ' : res.created ? 'GENERATED' : 'SKIPPED  ';
          console.log(
            `  ${tag} | ${voiceId.padEnd(7)} | curso:${course.curso_key.padEnd(28)} | ${kb} KB | ${dur}`,
          );
          return { generatedNow: res.created };
        });
      }
    }
  }

  const total = opts.limit ? Math.min(tasks.length, opts.limit) : tasks.length;
  let generated = 0;
  let generatedInBatch = 0;
  let skipped = 0;
  let failed = 0;
  let consecutiveErrors = 0;
  let stoppedEarly = false;

  console.log(
    `[${nowStamp()}] 🎙️  Pasada #${passNumber}: ${total} tareas (voces=${targetVoices.join(',')}, heal=${opts.heal}, batch=${opts.batchSize}, delay=${opts.delayMs}ms, batchPause=${opts.batchPauseMs}ms, maxConsecErr=${opts.maxConsecutiveErrors})`,
  );

  for (let i = 0; i < total; i++) {
    const task = tasks[i]!;
    process.stdout.write(`[${nowStamp()}][${String(i + 1).padStart(2, '0')}/${String(total).padStart(2, '0')}]`);
    try {
      const outcome = await task();
      if (outcome.generatedNow) {
        consecutiveErrors = 0;
        generated++;
        generatedInBatch++;

        if (i < total - 1) {
          if (opts.batchSize > 0 && generatedInBatch >= opts.batchSize) {
            console.log(
              `[${nowStamp()}] ☕ Lote de ${generatedInBatch} completado; descansando ${Math.round(opts.batchPauseMs / 1000)}s antes de los siguientes ${opts.batchSize}...`,
            );
            generatedInBatch = 0;
            await sleep(opts.batchPauseMs);
          } else if (opts.delayMs > 0) {
            await sleep(opts.delayMs);
          }
        }
      } else {
        skipped++;
      }
    } catch (err) {
      failed++;
      consecutiveErrors++;
      generatedInBatch = 0;
      console.error(`  FAILED    |`, err instanceof Error ? err.message : String(err));

      if (opts.maxConsecutiveErrors > 0 && consecutiveErrors >= opts.maxConsecutiveErrors) {
        stoppedEarly = true;
        console.warn(
          `[${nowStamp()}] ⏸️  Pausa preventiva tras ${consecutiveErrors} errores seguidos para no saturar voz.skrifna.uk.`,
        );
        break;
      }

      if (opts.errorCooldownMs > 0 && i < total - 1) {
        console.log(`[${nowStamp()}] ⏳ Esperando ${Math.round(opts.errorCooldownMs / 1000)}s antes del siguiente...`);
        await sleep(opts.errorCooldownMs);
      }
    }
  }

  console.log(
    `[${nowStamp()}] 📊 Resumen pasada #${passNumber}: generated=${generated}, skipped=${skipped}, failed=${failed}, stoppedEarly=${stoppedEarly}, total=${total}`,
  );

  return { generated, skipped, failed, stoppedEarly, total };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const targetVoices = opts.voiceFilter
    ? ALLOWED_VOICES.filter((v) => v === opts.voiceFilter)
    : [...ALLOWED_VOICES];

  if (targetVoices.length === 0) {
    throw new Error(
      `Voz "${opts.voiceFilter}" no reconocida. Permitidas: ${ALLOWED_VOICES.join(', ')}`,
    );
  }

  try {
    let pass = 1;
    while (true) {
      try {
        const res = await runPass(opts, targetVoices, pass);

        if (res.failed === 0 && !res.stoppedEarly) {
          console.log(`[${nowStamp()}] ✅ Banco de voces completado al 100% sin pendientes.`);
          break;
        }
      } catch (err) {
        if (!opts.waitUntilDone) throw err;
        console.warn(
          `[${nowStamp()}] ⚠️ Error temporal en pasada #${pass} (${err instanceof Error ? err.message : String(err)}). Reintentando tras pausa...`,
        );
      }

      if (!opts.waitUntilDone) {
        process.exitCode = 1;
        break;
      }

      const waitSec = Math.round(opts.pollCooldownMs / 1000);
      console.log(`[${nowStamp()}] 💤 Modo goteo activo: esperando ${waitSec}s antes de la pasada #${pass + 1}...`);
      await sleep(opts.pollCooldownMs);
      pass++;
    }
  } finally {
    await closeDb();
  }
}

main().catch((err) => {
  console.error('❌ Error fatal en generate-voice-bank:', err);
  process.exit(1);
});
