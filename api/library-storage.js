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

function inferKind({ name, metadata }) {
  const ct = String(metadata?.mimetype || metadata?.contentType || '').toLowerCase();
  if (ct.startsWith('image/')) return 'image';
  if (ct === 'application/pdf') return 'pdf';

  const n = String(name || '').toLowerCase();
  if (n.endsWith('.png') || n.endsWith('.jpg') || n.endsWith('.jpeg') || n.endsWith('.gif') || n.endsWith('.webp') || n.endsWith('.svg')) return 'image';
  if (n.endsWith('.pdf')) return 'pdf';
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
    if (allBuckets.length && !allBuckets.includes(bucket)) {
      return res.status(400).json({ ok: false, error: `Unknown bucket: ${bucket}` });
    }
    if (!allowedBuckets.includes(bucket)) {
      return res.status(400).json({ ok: false, error: `Bucket not allowed: ${bucket}` });
    }

    const prefix = safeText(req.query?.prefix || '', 600).trim();
    const limit = Math.min(200, Math.max(1, Number(req.query?.limit || 60)));

    const { data, error } = await supabase.storage.from(bucket).list(prefix || '', {
      limit,
      offset: 0,
      sortBy: { column: 'updated_at', order: 'desc' }
    });

    if (error) throw error;

    const supabaseUrl = String(process.env.SUPABASE_URL || '').trim();

    const items = (Array.isArray(data) ? data : [])
      .filter((x) => x && x.name)
      .map((x) => {
        const path = prefix ? `${prefix.replace(/\/$/, '')}/${x.name}` : x.name;
        const url = toPublicUrl({ supabaseUrl, bucket, path });
        const is_folder = !x.id && !x.metadata;
        return {
          name: x.name,
          path,
          bucket,
          url,
          is_folder,
          id: x.id || null,
          kind: is_folder ? 'folder' : inferKind({ name: x.name, metadata: x.metadata }),
          updated_at: x.updated_at || null,
          created_at: x.created_at || null,
          size: x.metadata?.size || x.metadata?.contentLength || null,
          content_type: x.metadata?.mimetype || x.metadata?.contentType || null
        };
      });

    return res.status(200).json({ ok: true, bucket, prefix, allowedBuckets, items });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
}
