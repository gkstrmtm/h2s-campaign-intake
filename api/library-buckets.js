import { applyCors } from './_lib/cors.js';
import { requireCrmDevAuth } from './_lib/auth.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';

function safeText(v, max = 500) {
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

async function listAllBuckets(supabase) {
  try {
    const { data, error } = await supabase.storage.listBuckets();
    if (error) throw error;
    const buckets = Array.isArray(data) ? data : [];
    return buckets
      .map((b) => ({ name: b?.name || null, public: b?.public ?? null }))
      .filter((b) => !!b.name);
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
    const all = await listAllBuckets(supabase);

    // Return preferred first (if they exist), then the rest.
    const allNames = all.map((b) => b.name);
    const preferredExisting = preferred.filter((n) => allNames.includes(n));
    const rest = all.filter((b) => !preferredExisting.includes(b.name));

    return res.status(200).json({
      ok: true,
      preferred: preferredExisting,
      buckets: [...preferredExisting.map((n) => ({ name: n })), ...rest]
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: safeText(err?.message || err, 500) });
  }
}
