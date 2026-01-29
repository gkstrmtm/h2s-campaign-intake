import { applyCors } from './_lib/cors.js';
import { requireCrmDevAuth } from './_lib/auth.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';

function isLikelyUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return false;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

function safeText(x, max = 500) {
  const s = String(x == null ? '' : x);
  if (s.length <= max) return s;
  return s.slice(0, max);
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'GET,POST,OPTIONS' });

  if (req.method === 'OPTIONS') return res.status(200).end();

  try {
    const auth = requireCrmDevAuth(req);
    if (!auth?.ok) return res.status(auth?.status || 401).json({ ok: false, error: auth?.error || 'Unauthorized' });

    const supabase = getSupabaseServiceClient();

    if (req.method === 'GET') {
      const { data, error } = await supabase
        .from('crm_brand_resources')
        .select('resource_id, kind, name, value, is_active, created_at, updated_at')
        .eq('is_active', true)
        .order('updated_at', { ascending: false });

      if (error) throw error;

      return res.status(200).json({ ok: true, resources: Array.isArray(data) ? data : [] });
    }

    if (req.method === 'POST') {
      const { action, resource } = req.body || {};

      const act = String(action || '').trim();

      if (act !== 'add_link' && act !== 'add_resource') {
        return res.status(400).json({ ok: false, error: 'Invalid action' });
      }

      const name = safeText(resource?.name || '', 200).trim();
      if (!name) return res.status(400).json({ ok: false, error: 'Missing name' });

      const now = new Date().toISOString();

      if (act === 'add_link') {
        const url = safeText(resource?.url || resource?.value?.url || '', 2000).trim();
        const add_utm_raw =
          resource?.add_utm !== undefined
            ? resource.add_utm
            : resource?.value?.add_utm;
        const add_utm = add_utm_raw == null ? true : !!add_utm_raw;

        if (!url) return res.status(400).json({ ok: false, error: 'Missing url' });
        if (!isLikelyUrl(url)) return res.status(400).json({ ok: false, error: 'Invalid url (must be http/https)' });

        const value = { url, add_utm };
        const { data, error } = await supabase
          .from('crm_brand_resources')
          .insert({ kind: 'link', name, value, is_active: true, created_at: now, updated_at: now })
          .select('resource_id, kind, name, value, is_active, created_at, updated_at')
          .single();
        if (error) throw error;
        return res.status(200).json({ ok: true, resource: data });
      }

      // add_resource
      const kind = safeText(resource?.kind || '', 40).trim().toLowerCase();
      if (!['image', 'file', 'pdf'].includes(kind)) {
        return res.status(400).json({ ok: false, error: 'Invalid kind (image|file|pdf)' });
      }

      const url = safeText(resource?.url || resource?.value?.url || '', 3000).trim();
      if (!url) return res.status(400).json({ ok: false, error: 'Missing url' });
      if (!isLikelyUrl(url)) return res.status(400).json({ ok: false, error: 'Invalid url (must be http/https)' });

      const content_type = safeText(resource?.content_type || resource?.value?.content_type || '', 200).trim() || null;
      const notes = safeText(resource?.notes || resource?.value?.notes || '', 500).trim() || null;
      const value = { url, content_type, notes };

      const { data, error } = await supabase
        .from('crm_brand_resources')
        .insert({ kind, name, value, is_active: true, created_at: now, updated_at: now })
        .select('resource_id, kind, name, value, is_active, created_at, updated_at')
        .single();

      if (error) throw error;
      return res.status(200).json({ ok: true, resource: data });
    }

    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
}
