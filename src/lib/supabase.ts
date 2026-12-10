import { createClient } from '@supabase/supabase-js';
import { env } from '../config/env.ts';

export const supabaseAdmin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  db: { schema: env.DB_SCHEMA },
  auth: { persistSession: false },
});
