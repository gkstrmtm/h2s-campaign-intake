import { applyCors } from './_lib/cors.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';
import { requireCrmDevAuth } from './_lib/auth.js';
import { getClientIp } from './_lib/request.js';
import { audit, nowIso } from './_lib/crm.js';
import crypto from 'crypto';

function slugifyTagKey(name) {
  const raw = String(name || '').trim().toLowerCase();
  const slug = raw
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .replace(/-+$/, '')
    .slice(0, 64);
  return slug || 'tag';
}

function suffix() {
  return crypto.randomBytes(3).toString('hex');
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'GET,POST,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();

  const auth = requireCrmDevAuth(req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });

  const supabase = getSupabaseServiceClient();
  const ip = getClientIp(req);
  const userAgent = req.headers['user-agent'] || null;

  // GET /api/tags?q=...&limit=...
  if (req.method === 'GET') {
    const q = String(req.query?.q || '').trim();
    const limit = Math.min(500, Math.max(1, Number(req.query?.limit || 200)));

    let query = supabase
      .from('crm_tags')
      .select('tag_id, created_at, name, unique_key')
      .order('name', { ascending: true })
      .limit(limit);

    if (q) {
      const safe = q.replace(/[%_]/g, '\\$&');
      query = query.or([`name.ilike.%${safe}%`, `unique_key.ilike.%${safe}%`].join(','));
    }

    const { data: tags, error } = await query;
    if (error) return res.status(500).json({ ok: false, error: error.message || 'Tags query failed' });
    return res.status(200).json({ ok: true, tags: tags || [] });
  }

  // POST /api/tags { name }
  if (req.method === 'POST') {
    const body = req.body || {};
    const name = String(body.name || '').trim();
    if (!name) return res.status(400).json({ ok: false, error: 'Missing name' });

    const baseKey = slugifyTagKey(name);

    // Try a handful of unique_key candidates.
    const candidates = [baseKey];
    for (let i = 0; i < 8; i++) candidates.push(`${baseKey}-${suffix()}`);

    let created = null;
    for (const unique_key of candidates) {
      const { data, error } = await supabase
        .from('crm_tags')
        .insert({ created_at: nowIso(), name, unique_key })
        .select('tag_id, created_at, name, unique_key')
        .single();

      if (!error && data) {
        created = data;
        break;
      }

      const msg = String(error?.message || '');
      // Unique key collision; retry with a new suffix.
      if (msg.toLowerCase().includes('duplicate') || msg.toLowerCase().includes('unique')) {
        continue;
      }

      return res.status(500).json({ ok: false, error: error?.message || 'Failed to create tag' });
    }

    if (!created) return res.status(500).json({ ok: false, error: 'Failed to create tag (could not pick unique key)' });

    await audit({
      action: 'tag.create',
      entity_type: 'crm_tags',
      entity_id: String(created.tag_id),
      details: { name: created.name, unique_key: created.unique_key },
      ip,
      userAgent
    });

    return res.status(200).json({ ok: true, tag: created });
  }

  return res.status(405).json({ ok: false, error: 'Method not allowed' });
}
