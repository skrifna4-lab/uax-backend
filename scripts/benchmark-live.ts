import { app } from '../src/app.ts';
import { signUserToken } from '../src/lib/auth-token.ts';
import { closeDb } from '../src/lib/db.ts';
import {
  clearAllWatches,
  getAulaCourses,
  getAulaGeneral,
  scanAulaRadar,
} from '../src/services/aula.service.ts';
import {
  fetchCompleteErp,
  listErpSurveys,
} from '../src/services/erp.service.ts';
import { findUserByCodigo } from '../src/services/uax-db.service.ts';

const TARGET_CODIGO = process.env.BENCHMARK_CODIGO || '024120200k';

async function measure<T>(label: string, fn: () => Promise<T>): Promise<T | null> {
  const t0 = performance.now();
  try {
    const result = await fn();
    const ms = Math.round(performance.now() - t0);
    console.log(`  ✅ ${label.padEnd(42)} -> ${ms} ms`);
    return result;
  } catch (err: any) {
    const ms = Math.round(performance.now() - t0);
    console.log(`  ⚠️ ${label.padEnd(42)} -> FAIL (${ms} ms): ${err?.message || err}`);
    return null;
  }
}

async function main() {
  try {
    const user = await findUserByCodigo(TARGET_CODIGO);
    if (!user) {
      throw new Error(`No existe el usuario "${TARGET_CODIGO}" en uax.users`);
    }

    console.log(`🔎 Benchmark en vivo (SOLO LECTURA) para código=${user.codigo} (${user.id}):\n`);

    const coursesCold = await measure('Aula Courses (COLD)', () =>
      getAulaCourses(user.id, { forceRefresh: true }),
    );
    if (coursesCold) {
      console.log(
        `     ↳ source=${coursesCold.source}, totalCourses=${coursesCold.courses.length}, inprogress=${coursesCold.courses.filter((c) => c.classification === 'inprogress').length}`,
      );
    }

    await measure('Aula Courses (WARM CACHE)', () => getAulaCourses(user.id));

    const radarCold = await measure('Aula Radar Tareas (COLD)', () =>
      scanAulaRadar(user.id, { forceRefresh: true }),
    );
    if (radarCold) {
      console.log(
        `     ↳ mode=${radarCold.telemetry.mode}, courses=${radarCold.course_count}, assignments=${radarCold.items.length}, counts=${JSON.stringify(radarCold.counts)}`,
      );
    }

    await measure('Aula Radar Tareas (WARM CACHE)', () => scanAulaRadar(user.id));

    await measure('Aula General Calendar (WS-First)', () =>
      getAulaGeneral(user.id, 'calendar'),
    );
    await measure('Aula General Notifications (WS-First)', () =>
      getAulaGeneral(user.id, 'notifications'),
    );

    const erpComplete = await measure('ERP Complete (Parallel + Auto-Relogin)', () =>
      fetchCompleteErp(user.id),
    );
    if (erpComplete) {
      console.log(
        `     ↳ semester=${erpComplete.semester}, reports=[${Object.keys(erpComplete.reports).join(', ')}], errors=${JSON.stringify(erpComplete.errors)}`,
      );
    }

    const encuestas = await measure('ERP Encuestas List (Read-Only)', () =>
      listErpSurveys(user.id),
    );
    if (encuestas) {
      console.log(`     ↳ total_encuestas=${encuestas.total_encuestas}`);
    }

    const { token } = signUserToken({ idUser: user.id, codigo: user.codigo });
    const packCold = await measure('POST /api/v1/voces/pack (Opus Inline COLD)', async () => {
      const res = await app.request('/api/v1/voces/pack', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept-Encoding': 'gzip',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ voiceId: 'kumanta', generarFaltantes: false, inline: true }),
      });
      const buf = Buffer.from(await res.arrayBuffer());
      return { status: res.status, wireBytes: buf.byteLength, encoding: res.headers.get('content-encoding') };
    });
    if (packCold) {
      console.log(
        `     ↳ status=${packCold.status}, wireSize=${(packCold.wireBytes / 1024).toFixed(1)} KB, encoding=${packCold.encoding ?? 'identity'}`,
      );
    }

    await measure('POST /api/v1/voces/pack (Opus Inline WARM)', async () => {
      const res = await app.request('/api/v1/voces/pack', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept-Encoding': 'gzip',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ voiceId: 'kumanta', generarFaltantes: false, inline: true }),
      });
      return res.status;
    });
  } finally {
    clearAllWatches();
    await closeDb();
  }
}

main().catch((err) => {
  console.error('❌ Benchmark error:', err);
  process.exit(1);
});
