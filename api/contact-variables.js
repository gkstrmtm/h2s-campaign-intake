import { applyCors } from './_lib/cors.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';
import { requireCrmDevAuth } from './_lib/auth.js';
import { getClientIp } from './_lib/request.js';
import { audit, nowIso } from './_lib/crm.js';

function normalizeKey(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;
  // Normalize to token-friendly keys (used as {key}).
  const k = raw
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!k) return null;
  if (k.length > 64) return k.slice(0, 64);
  return k;
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'POST,DELETE,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();

  const auth = requireCrmDevAuth(req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });

  if (req.method !== 'POST' && req.method !== 'DELETE') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  const supabase = getSupabaseServiceClient();
  const ip = getClientIp(req);
  const userAgent = req.headers['user-agent'] || null;

  const body = req.body || {};
  const contact_id = String(body.contact_id || '').trim();
  const keyInput = body.key;

  if (!contact_id) return res.status(400).json({ ok: false, error: 'Missing contact_id' });

  const key = normalizeKey(keyInput);
  if (!key) return res.status(400).json({ ok: false, error: 'Missing/invalid key' });

  const { data: contact, error: cErr } = await supabase
    .from('crm_contacts')
    .select('contact_id, attributes')
    .eq('contact_id', contact_id)
    .single();

  if (cErr || !contact) return res.status(404).json({ ok: false, error: 'Contact not found' });

  const attrs = contact.attributes && typeof contact.attributes === 'object' ? contact.attributes : {};
  const existing = attrs.custom_vars && typeof attrs.custom_vars === 'object' ? attrs.custom_vars : {};

  let nextCustom = { ...existing };

  if (req.method === 'DELETE') {
    delete nextCustom[key];
  } else {
    const valueRaw = body.value;
    const value = valueRaw == null ? '' : String(valueRaw);
    if (value.length > 5000) return res.status(400).json({ ok: false, error: 'Value too long (max 5000 chars)' });
    nextCustom[key] = value;
  }

  const nextAttrs = { ...attrs, custom_vars: nextCustom };

  const { data: saved, error: uErr } = await supabase
    .from('crm_contacts')
    .update({ attributes: nextAttrs, updated_at: nowIso() })
    .eq('contact_id', contact_id)
    .select('contact_id, attributes')
    .single();

  if (uErr || !saved) return res.status(500).json({ ok: false, error: uErr?.message || 'Update failed' });

  await audit({
    action: req.method === 'DELETE' ? 'contact.variable.delete' : 'contact.variable.set',
    entity_type: 'crm_contacts',
    entity_id: contact_id,
    details: { key, ...(req.method === 'DELETE' ? {} : { value: nextCustom[key] }) },
    ip,
    userAgent,
    actor_type: auth.mode === 'internal' ? 'api_key' : 'system',
    actor_id: auth.mode || 'api'
  });

  return res.status(200).json({ ok: true, contact_id, key, custom_vars: saved.attributes?.custom_vars || {} });
}
