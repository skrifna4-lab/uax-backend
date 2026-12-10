import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { env } from '../src/config/env.ts';
import { closeDb, db } from '../src/lib/db.ts';
import { ensureBucket } from '../src/lib/storage.ts';

async function main() {
  try {
    const sqlDir = join(import.meta.dir, '..', 'sql');
    const sqlFiles = readdirSync(sqlDir)
      .filter((name) => name.toLowerCase().endsWith('.sql'))
      .sort((a, b) => a.localeCompare(b));

    for (const fileName of sqlFiles) {
      const sqlPath = join(sqlDir, fileName);
      const sqlContent = await Bun.file(sqlPath).text();
      console.log(`📦 Aplicando migración ${fileName} para schema "${env.DB_SCHEMA}"...`);
      await db.query(sqlContent);
    }

    const tablesRes = await db.query<{ table_name: string }>(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = $1 AND table_type = 'BASE TABLE'
       ORDER BY table_name`,
      [env.DB_SCHEMA],
    );
    const tables = tablesRes.rows.map((r) => r.table_name);
    console.log(`✅ Schema "${env.DB_SCHEMA}" listo con ${tables.length} tablas:`, tables.join(', '));

    console.log(`🪣 Verificando/creando bucket "${env.SUPABASE_STORAGE_BUCKET}" en Supabase Storage...`);
    const bucketResult = await ensureBucket(env.SUPABASE_STORAGE_BUCKET, {
      public: true,
      fileSizeLimit: 52_428_800,
      allowedMimeTypes: null,
    });

    console.log(
      bucketResult.created
        ? `✅ Bucket "${env.SUPABASE_STORAGE_BUCKET}" creado correctamente (público).`
        : `✅ Bucket "${env.SUPABASE_STORAGE_BUCKET}" ya existía y está verificado.`,
    );
  } finally {
    await closeDb();
  }
}

main().catch((err) => {
  console.error('❌ Error en setup-infra:', err);
  process.exit(1);
});
