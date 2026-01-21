import { applyCors } from './_lib/cors.js';
import { requireCrmDevAuth } from './_lib/auth.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';

function safeText(x, max = 500) {
  const s = String(x == null ? '' : x);
  if (s.length <= max) return s;
  return s.slice(0, max);
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'GET,POST,OPTIONS' });

  if (req.method === 'OPTIONS') return res.status(200).end();

  try {
    requireCrmDevAuth(req);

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

      if (String(action) !== 'add_link') {
        return res.status(400).json({ ok: false, error: 'Invalid action' });
      }

      const name = safeText(resource?.name || '', 200).trim();
      const url = safeText(resource?.url || resource?.value?.url || '', 2000).trim();
      const add_utm_raw =
        resource?.add_utm !== undefined
          ? resource.add_utm
          : resource?.value?.add_utm;
      const add_utm = add_utm_raw == null ? true : !!add_utm_raw;

      if (!name) return res.status(400).json({ ok: false, error: 'Missing name' });
      if (!url) return res.status(400).json({ ok: false, error: 'Missing url' });

      const now = new Date().toISOString();
      const value = { url, add_utm };

      const { data, error } = await supabase
        .from('crm_brand_resources')
        .insert({ kind: 'link', name, value, is_active: true, created_at: now, updated_at: now })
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
