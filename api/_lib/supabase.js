import { createClient } from '@supabase/supabase-js';

export function getSupabaseServiceClient() {
  const supabaseUrl = String(process.env.SUPABASE_URL || '')
    .trim()
    .replace(/[\r\n]+/g, '')
    .replace(/\\r\\n/g, '')
    .replace(/\\r/g, '')
    .replace(/\\n/g, '');
  const supabaseKey = String(
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
      process.env.SUPABASE_SERVICE_KEY ||
      process.env.SUPABASE_ANON_KEY ||
      ''
  )
    .trim()
    .replace(/[\r\n]+/g, '')
    .replace(/\\r\\n/g, '')
    .replace(/\\r/g, '')
    .replace(/\\n/g, '');

  if (!supabaseUrl || !supabaseKey) {
    throw new Error(
      'Missing Supabase credentials (SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY)'
    );
  }

  return createClient(supabaseUrl, supabaseKey);
}
