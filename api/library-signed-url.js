import { applyCors } from './_lib/cors.js';
import { requireCrmDevAuth } from './_lib/auth.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';

function safeText(v, max = 1200) {
  const s = v == null ? '' : String(v);
  return s.length > max ? s.slice(0, max) : s;
}

function parsePreferredBuckets() {
  const raw = String(process.env.SUPABASE_LIBRARY_BUCKETS || '').trim();
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

async function listBucketNames(supabase) {
  try {
    const { data, error } = await supabase.storage.listBuckets();
    if (error) throw error;
    return (Array.isArray(data) ? data : []).map((b) => b?.name).filter(Boolean);
  } catch {
    return [];
  }
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'GET,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  const auth = requireCrmDevAuth(req);
  if (!auth?.ok) return res.status(auth?.status || 401).json({ ok: false, error: auth?.error || 'Unauthorized' });

  try {
    const supabase = getSupabaseServiceClient();
    const preferred = parsePreferredBuckets();
    const allBuckets = await listBucketNames(supabase);
    const allowedBuckets = Array.from(new Set([...(preferred.length ? preferred : ['crm-library']), ...allBuckets]));

    const bucket = safeText(req.query?.bucket || '', 200).trim() || allowedBuckets[0];
    const path = safeText(req.query?.path || '', 1200).trim();

    if (allBuckets.length && !allBuckets.includes(bucket)) {
      return res.status(400).json({ ok: false, error: `Unknown bucket: ${bucket}` });
    }
    if (!bucket || !allowedBuckets.includes(bucket)) {
      return res.status(400).json({ ok: false, error: `Bucket not allowed: ${bucket}` });
    }
    if (!path) return res.status(400).json({ ok: false, error: 'Missing path' });

    const expiresIn = Math.min(60 * 60 * 24, Math.max(60, Number(req.query?.expires || 3600)));

    const { data, error } = await supabase.storage.from(bucket).createSignedUrl(path, expiresIn);
    if (error) throw error;

    const signedUrl = data?.signedUrl || data?.signedURL || null;
    if (!signedUrl) return res.status(500).json({ ok: false, error: 'Failed to create signed URL' });

    return res.status(200).json({ ok: true, bucket, path, expires_in: expiresIn, signed_url: signedUrl });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
}
