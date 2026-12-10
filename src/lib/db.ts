import pg, { type QueryResult, type QueryResultRow } from 'pg';
import { env } from '../config/env.ts';

export const db = new pg.Pool({
  connectionString: env.DATABASE_URL,
  max: 20,
  idleTimeoutMillis: 60_000,
  connectionTimeoutMillis: 10_000,
  keepAlive: true,
  keepAliveInitialDelayMillis: 10_000,
});

export async function warmDbPool(): Promise<void> {
  try {
    await db.query('SELECT 1');
  } catch (err) {
    console.warn('[pg-warmup]', err instanceof Error ? err.message : String(err));
  }
}

// Evita caída del proceso si Supavisor recicla una conexión inactiva
db.on('error', (err) => {
  console.warn('[pg-pool]', err.message);
});

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[],
): Promise<QueryResult<T>> {
  return db.query<T>(text, params);
}

export interface DbHealthReport {
  ok: boolean;
  schema: string;
  schemaExists: boolean;
  tables: string[];
  serverTime?: string;
  error?: string;
}

export async function checkDbHealth(): Promise<DbHealthReport> {
  try {
    const timeRes = await db.query<{ now: string }>('SELECT NOW()::text AS now');
    const schemaRes = await db.query<{ exists: boolean }>(
      'SELECT EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = $1) AS exists',
      [env.DB_SCHEMA],
    );
    const tablesRes = await db.query<{ table_name: string }>(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = $1 AND table_type = 'BASE TABLE'
       ORDER BY table_name`,
      [env.DB_SCHEMA],
    );

    const schemaExists = Boolean(schemaRes.rows[0]?.exists);
    return {
      ok: schemaExists,
      schema: env.DB_SCHEMA,
      schemaExists,
      tables: tablesRes.rows.map((r) => r.table_name),
      serverTime: timeRes.rows[0]?.now,
    };
  } catch (err) {
    return {
      ok: false,
      schema: env.DB_SCHEMA,
      schemaExists: false,
      tables: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function closeDb(): Promise<void> {
  await db.end();
}
