import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().positive().default(3001),
  PUBLIC_PORT: z.coerce.number().int().nonnegative().default(25565),
  RELEASES_PUBLIC_URL: z.string().url().optional().default('https://uax.skrifna.uk'),
  RELEASES_DIR: z.string().optional().default(''),
  ADMIN_PUBLISH_USER: z.string().min(1).default('uaxadmin'),
  ADMIN_PUBLISH_PASS: z.string().min(6).default('UAX-Publish-2026!'),
  ADMIN_PUBLISH_TOKEN: z.string().optional().default(''),
  MCP_PORT: z.coerce.number().int().nonnegative().default(8654),
  MCP_PUBLIC_URL: z.string().url().optional().default('https://uax.skrifna.uk'),

  DATABASE_URL: z.string().min(1),
  DATABASE_POOLER_URL: z.string().optional(),
  DB_SCHEMA: z
    .string()
    .regex(/^[a-z_][a-z0-9_]*$/, 'DB_SCHEMA debe ser un identificador SQL en minúsculas')
    .default('uax'),

  SUPABASE_URL: z.string().url(),
  SUPABASE_PUBLIC_URL: z.string().url().optional(),
  SUPABASE_ANON_KEY: z.string().min(1),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  SUPABASE_STORAGE_BUCKET: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]*$/, 'SUPABASE_STORAGE_BUCKET debe ser minúsculas/números/guiones')
    .default('uax'),

  VAULT_ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'VAULT_ENCRYPTION_KEY debe tener 64 caracteres hexadecimales (32 bytes)'),
  CORS_ORIGIN: z.string().default('*'),

  UAX_API_KEY: z.string().optional().default(''),
  KEEPALIVE_ENABLED: z
    .string()
    .optional()
    .default('true')
    .transform((v) => v.toLowerCase() !== 'false' && v !== '0'),
  KEEPALIVE_INTERVAL_MS: z.coerce.number().int().positive().default(5 * 60 * 1000),
  KEEPALIVE_ACTIVE_WINDOW_MS: z.coerce.number().int().positive().default(30 * 60 * 1000),

  FIREBASE_SERVICE_ACCOUNT_PATH: z
    .string()
    .optional()
    .default('./credentials/firebase-service-account.json'),
  FIREBASE_SERVICE_ACCOUNT_JSON: z.string().optional().default(''),
  FIREBASE_SERVICE_ACCOUNT_BASE64: z.string().optional().default(''),
  TASK_MONITOR_ENABLED: z
    .string()
    .optional()
    .default('true')
    .transform((v) => v.toLowerCase() !== 'false' && v !== '0'),
  TASK_MONITOR_INTERVAL_MS: z.coerce.number().int().positive().default(10 * 60 * 1000),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('❌ Variables de entorno inválidas:', parsed.error.flatten().fieldErrors);
  throw new Error('Configuración de entorno inválida');
}

export const env = parsed.data;
export const SUPABASE_STORAGE_PUBLIC_BASE = `${env.SUPABASE_URL.replace(/\/+$/, '')}/storage/v1/object/public`;
