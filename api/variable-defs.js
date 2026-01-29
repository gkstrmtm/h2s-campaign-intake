import { applyCors } from './_lib/cors.js';
import { requireCrmDevAuth } from './_lib/auth.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';
import { getClientIp } from './_lib/request.js';
import { audit, nowIso } from './_lib/crm.js';

const KIND = 'contact_var';

function safeText(x, max = 300) {
  const s = String(x == null ? '' : x);
  return s.length > max ? s.slice(0, max) : s;
}

function normalizeKey(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;
  const k = raw
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!k) return null;
  return k.length > 64 ? k.slice(0, 64) : k;
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'GET,POST,DELETE,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();

  const auth = requireCrmDevAuth(req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });

  const supabase = getSupabaseServiceClient();
  const ip = getClientIp(req);
  const userAgent = req.headers['user-agent'] || null;

  if (req.method === 'GET') {
    const { data, error } = await supabase
      .from('crm_brand_resources')
      .select('resource_id, name, value, created_at, updated_at, is_active')
      .eq('kind', KIND)
      .eq('is_active', true)
      .order('name', { ascending: true });

    if (error) return res.status(500).json({ ok: false, error: error.message });

    const defs = (Array.isArray(data) ? data : []).map((r) => ({
      resource_id: r.resource_id,
      key: String(r.name || '').trim(),
      meaning: String(r?.value?.meaning || r?.value?.description || '').trim() || null,
      updated_at: r.updated_at,
      created_at: r.created_at
    }));

    return res.status(200).json({ ok: true, defs });
  }

  if (req.method === 'POST') {
    const body = req.body || {};
    const key = normalizeKey(body.key);
    if (!key) return res.status(400).json({ ok: false, error: 'Missing/invalid key' });

    const meaning = safeText(body.meaning ?? body.description ?? '', 500).trim() || null;

    const { data: existing, error: eErr } = await supabase
      .from('crm_brand_resources')
      .select('resource_id, is_active')
      .eq('kind', KIND)
      .eq('name', key)
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (eErr) return res.status(500).json({ ok: false, error: eErr.message });

    const now = nowIso();

    if (existing && existing.resource_id) {
      const { data: updated, error: uErr } = await supabase
        .from('crm_brand_resources')
        .update({ value: { meaning }, is_active: true, updated_at: now })
        .eq('resource_id', existing.resource_id)
        .select('resource_id, name, value, created_at, updated_at')
        .single();

      if (uErr || !updated) return res.status(500).json({ ok: false, error: uErr?.message || 'Update failed' });

      await audit({
        action: 'variable_def.upsert',
        entity_type: 'crm_brand_resources',
        entity_id: String(updated.resource_id),
        details: { key, meaning },
        ip,
        userAgent,
        actor_type: auth.mode === 'internal' ? 'api_key' : 'system',
        actor_id: auth.mode || 'api'
      });

      return res.status(200).json({ ok: true, def: { resource_id: updated.resource_id, key, meaning } });
    }

    const { data: created, error: cErr } = await supabase
      .from('crm_brand_resources')
      .insert({ kind: KIND, name: key, value: { meaning }, is_active: true, created_at: now, updated_at: now })
      .select('resource_id, name, value, created_at, updated_at')
      .single();

    if (cErr || !created) return res.status(500).json({ ok: false, error: cErr?.message || 'Create failed' });

    await audit({
      action: 'variable_def.create',
      entity_type: 'crm_brand_resources',
      entity_id: String(created.resource_id),
      details: { key, meaning },
      ip,
      userAgent,
      actor_type: auth.mode === 'internal' ? 'api_key' : 'system',
      actor_id: auth.mode || 'api'
    });

    return res.status(200).json({ ok: true, def: { resource_id: created.resource_id, key, meaning } });
  }

  if (req.method === 'DELETE') {
    const body = req.body || {};
    const key = normalizeKey(body.key);
    if (!key) return res.status(400).json({ ok: false, error: 'Missing/invalid key' });

    const { data: existing, error: eErr } = await supabase
      .from('crm_brand_resources')
      .select('resource_id')
      .eq('kind', KIND)
      .eq('name', key)
      .eq('is_active', true)
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (eErr) return res.status(500).json({ ok: false, error: eErr.message });
    if (!existing || !existing.resource_id) return res.status(404).json({ ok: false, error: 'Variable def not found' });

    const { error: dErr } = await supabase
      .from('crm_brand_resources')
      .update({ is_active: false, updated_at: nowIso() })
      .eq('resource_id', existing.resource_id);

    if (dErr) return res.status(500).json({ ok: false, error: dErr.message });

    await audit({
      action: 'variable_def.delete',
      entity_type: 'crm_brand_resources',
      entity_id: String(existing.resource_id),
      details: { key },
      ip,
      userAgent,
      actor_type: auth.mode === 'internal' ? 'api_key' : 'system',
      actor_id: auth.mode || 'api'
    });

    return res.status(200).json({ ok: true, key });
  }

  return res.status(405).json({ ok: false, error: 'Method not allowed' });
}
