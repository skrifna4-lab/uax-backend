import { env } from '../src/config/env.ts';
import { checkDbHealth, closeDb } from '../src/lib/db.ts';
import { listBuckets } from '../src/lib/storage.ts';

async function main() {
  try {
    const dbReport = await checkDbHealth();
    const buckets = await listBuckets();
    const targetBucket = buckets.find(
      (b) => b.id === env.SUPABASE_STORAGE_BUCKET || b.name === env.SUPABASE_STORAGE_BUCKET,
    );

    const summary = {
      ok: dbReport.ok && Boolean(targetBucket),
      db: dbReport,
      storage: {
        url: env.SUPABASE_URL,
        targetBucket: env.SUPABASE_STORAGE_BUCKET,
        bucketExists: Boolean(targetBucket),
        bucketPublic: targetBucket?.public ?? false,
        allBuckets: buckets.map((b) => b.name),
      },
    };

    console.log(JSON.stringify(summary, null, 2));
    if (!summary.ok) {
      process.exitCode = 1;
    }
  } finally {
    await closeDb();
  }
}

main().catch((err) => {
  console.error('❌ Error en check-health:', err);
  process.exit(1);
});
