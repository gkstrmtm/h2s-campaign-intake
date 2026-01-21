import { createClient } from '@supabase/supabase-js';

export function getSupabaseServiceClient() {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SERVICE_KEY ||
    process.env.SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseKey) {
    throw new Error(
      'Missing Supabase credentials (SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY)'
    );
  }

  return createClient(supabaseUrl, supabaseKey);
}
