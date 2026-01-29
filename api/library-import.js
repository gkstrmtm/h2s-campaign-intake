import { applyCors } from './_lib/cors.js';
import { requireCrmDevAuth } from './_lib/auth.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';

function safeText(v, max = 500) {
  const s = v == null ? '' : String(v);
  return s.length > max ? s.slice(0, max) : s;
}

function toPublicUrl({ supabaseUrl, bucket, path }) {
  const base = String(supabaseUrl || '').trim().replace(/\/$/, '');
  if (!base) return null;
  const encodedPath = String(path || '')
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return `${base}/storage/v1/object/public/${encodeURIComponent(bucket)}/${encodedPath}`;
}

function inferKindFromPath(path) {
  const p = String(path || '').toLowerCase();
  if (p.endsWith('.pdf')) return 'pdf';
  if (p.endsWith('.png') || p.endsWith('.jpg') || p.endsWith('.jpeg') || p.endsWith('.gif') || p.endsWith('.webp') || p.endsWith('.svg')) return 'image';
  return 'file';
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
  applyCors(req, res, { methods: 'POST,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  const auth = requireCrmDevAuth(req);
  if (!auth?.ok) return res.status(auth?.status || 401).json({ ok: false, error: auth?.error || 'Unauthorized' });

  try {
    const supabase = getSupabaseServiceClient();
    const preferred = parsePreferredBuckets();
    const allBuckets = await listBucketNames(supabase);
    const allowedBuckets = Array.from(new Set([...(preferred.length ? preferred : ['crm-library']), ...allBuckets]));

    const bucket = safeText(req.body?.bucket || '', 200).trim() || allowedBuckets[0];
    if (allBuckets.length && !allBuckets.includes(bucket)) {
      return res.status(400).json({ ok: false, error: `Unknown bucket: ${bucket}` });
    }
    if (!allowedBuckets.includes(bucket)) {
      return res.status(400).json({ ok: false, error: `Bucket not allowed: ${bucket}` });
    }

    const paths = Array.isArray(req.body?.paths) ? req.body.paths : [];
    const cleanedPaths = paths
      .map((p) => safeText(p, 1200).trim())
      .filter(Boolean)
      .slice(0, 200);

    if (!cleanedPaths.length) return res.status(400).json({ ok: false, error: 'Missing paths[]' });

    const supabaseUrl = String(process.env.SUPABASE_URL || '').trim();
    if (!supabaseUrl) return res.status(500).json({ ok: false, error: 'Missing SUPABASE_URL' });

    const now = new Date().toISOString();

    const rows = cleanedPaths.map((path) => {
      const url = toPublicUrl({ supabaseUrl, bucket, path });
      const kind = safeText(req.body?.kind || '', 20).trim().toLowerCase() || inferKindFromPath(path);
      const nameFromBody = safeText(req.body?.name || '', 200).trim();
      const baseName = path.split('/').filter(Boolean).slice(-1)[0] || 'Resource';
      const name = nameFromBody || baseName;

      return {
        kind: ['image', 'file', 'pdf'].includes(kind) ? kind : inferKindFromPath(path),
        name,
        value: {
          url,
          bucket,
          path,
          notes: safeText(req.body?.notes || '', 500).trim() || null
        },
        is_active: true,
        created_at: now,
        updated_at: now
      };
    });

    const { data, error } = await supabase
      .from('crm_brand_resources')
      .insert(rows)
      .select('resource_id, kind, name, value, is_active, created_at, updated_at');

    if (error) throw error;

    return res.status(200).json({ ok: true, imported: Array.isArray(data) ? data : [], count: Array.isArray(data) ? data.length : 0 });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
}
