import { closeDb, query } from '../src/lib/db.ts';
import {
  ALLOWED_VOICES,
  generateAndStoreSalonAudio,
} from '../src/lib/voz.ts';

function buildCatalog(): { priority: string[]; full: string[] } {
  const priority = ['A-201', 'A-302', 'A-303', 'C-104', 'C-109'];
  const all = new Set<string>(priority);

  // Pabellón A: pisos 2..6 (A-201..A-604)
  for (let floor = 2; floor <= 6; floor++) {
    for (let room = 1; room <= 4; room++) {
      all.add(`A-${floor}0${room}`);
    }
  }

  // Pabellón B: pisos 2..8 (B-201..B-804)
  for (let floor = 2; floor <= 8; floor++) {
    for (let room = 1; room <= 4; room++) {
      all.add(`B-${floor}0${room}`);
    }
  }

  // Pabellón C: piso 1 (C-101..C-109) + pisos 2..8 (C-201..C-804)
  for (let room = 1; room <= 9; room++) {
    all.add(`C-10${room}`);
  }
  for (let floor = 2; floor <= 8; floor++) {
    for (let room = 1; room <= 4; room++) {
      all.add(`C-${floor}0${room}`);
    }
  }

  return { priority, full: Array.from(all) };
}

function getArg(flag: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`${flag}=`));
  return hit ? hit.slice(flag.length + 1) : undefined;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const priorityOnly = process.argv.includes('--priority-only');
  const force = process.argv.includes('--force');
  const heal = process.argv.includes('--heal');
  const voicesArg = getArg('--voices') || 'kumanta';
  const voices =
    voicesArg === 'all'
      ? [...ALLOWED_VOICES]
      : voicesArg
          .split(',')
          .map((v) => v.trim())
          .filter(Boolean);

  const batchSize = Number.parseInt(getArg('--batch-size') || '2', 10) || 2;
  const delayMs = Number.parseInt(getArg('--delay') || '10000', 10) || 10000;
  const batchPauseMs = Number.parseInt(getArg('--batch-pause') || '60000', 10) || 60000;
  const maxConsecErr = Number.parseInt(getArg('--max-consecutive-errors') || '2', 10) || 2;

  const { priority, full } = buildCatalog();
  const salons = priorityOnly ? priority : full;

  console.log(
    `🏫 Generador de Voces de Salones: ${salons.length} salones × ${voices.length} voz(es) [${voices.join(', ')}] (priorityOnly=${priorityOnly}, batch=${batchSize})`,
  );

  try {
    const existingRes = await query<{ salon_label: string; voice_model_id: string }>(
      `SELECT salon_label, voice_model_id FROM uax.voz_audios_salones`,
    );
    const existingSet = new Set(
      existingRes.rows.map((r) => `${r.voice_model_id}:${r.salon_label.toUpperCase()}`),
    );

    const tasks: Array<{ voiceId: string; salonLabel: string }> = [];
    for (const voiceId of voices) {
      for (const salonLabel of salons) {
        if (!force && !heal && existingSet.has(`${voiceId}:${salonLabel.toUpperCase()}`)) {
          continue;
        }
        tasks.push({ voiceId, salonLabel });
      }
    }

    console.log(`📋 Pendientes reales por sintetizar: ${tasks.length}`);
    let generated = 0;
    let skipped = 0;
    let failed = 0;
    let consecErr = 0;
    let batchCount = 0;

    for (let i = 0; i < tasks.length; i++) {
      const t = tasks[i]!;
      const label = `[${i + 1}/${tasks.length}] ${t.voiceId} | ${t.salonLabel}`;
      try {
        const res = await generateAndStoreSalonAudio({
          voiceId: t.voiceId,
          salonLabel: t.salonLabel,
          force,
          heal,
        });
        consecErr = 0;
        if (res.created) {
          generated++;
          batchCount++;
          console.log(
            `✅ ${label} -> "${res.row.texto_usado}" (${res.row.duration_ms}ms, opus=${res.row.opus_size_bytes}B)`,
          );
          if (i < tasks.length - 1) {
            if (batchCount >= batchSize) {
              batchCount = 0;
              console.log(`⏸️  Pausa de lote (${batchPauseMs / 1000}s)...`);
              await wait(batchPauseMs);
            } else {
              await wait(delayMs);
            }
          }
        } else {
          skipped++;
        }
      } catch (err: any) {
        failed++;
        consecErr++;
        console.warn(`❌ ${label} falló: ${err?.message || err}`);
        if (consecErr >= maxConsecErr) {
          console.warn(
            `🛑 Detenido preventivamente tras ${consecErr} errores consecutivos.`,
          );
          break;
        }
        await wait(delayMs);
      }
    }

    console.log(
      `\n📊 Resumen Salones: generated=${generated}, skipped=${skipped}, failed=${failed}`,
    );
  } finally {
    await closeDb();
  }
}

main().catch((err) => {
  console.error('❌ Error en generate-salones-voices:', err);
  process.exit(1);
});
