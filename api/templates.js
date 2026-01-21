import { applyCors } from './_lib/cors.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';
import { requireCrmDevAuth } from './_lib/auth.js';
import { getClientIp } from './_lib/request.js';
import { audit, nowIso } from './_lib/crm.js';

function pick(obj, keys) {
  const out = {};
  keys.forEach((k) => {
    if (Object.prototype.hasOwnProperty.call(obj, k)) out[k] = obj[k];
  });
  return out;
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'GET,POST,PATCH,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();

  const auth = requireCrmDevAuth(req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });

  const supabase = getSupabaseServiceClient();
  const ip = getClientIp(req);
  const userAgent = req.headers['user-agent'] || null;

  // GET /api/templates?template_set_id=... (or list)
  if (req.method === 'GET') {
    const template_set_id = String(req.query?.template_set_id || '').trim();

    if (template_set_id) {
      const { data: set, error } = await supabase
        .from('crm_template_sets')
        .select('*')
        .eq('template_set_id', template_set_id)
        .single();

      if (error || !set) return res.status(404).json({ ok: false, error: 'Not found' });

      const { data: versions } = await supabase
        .from('crm_template_versions')
        .select('*')
        .eq('template_set_id', template_set_id)
        .order('version_number', { ascending: false });

      return res.status(200).json({ ok: true, template_set: set, versions: versions || [] });
    }

    const kind = req.query?.kind ? String(req.query.kind) : null;
    const category = req.query?.category ? String(req.query.category) : null;

    let q = supabase.from('crm_template_sets').select('*').order('updated_at', { ascending: false }).limit(200);
    if (kind) q = q.eq('kind', kind);
    if (category) q = q.eq('category', category);

    const { data } = await q;
    return res.status(200).json({ ok: true, template_sets: data || [] });
  }

  // POST /api/templates { action: 'create_set' | 'create_version', ... }
  if (req.method === 'POST') {
    const body = req.body || {};
    const action = String(body.action || '').trim();

    if (action === 'create_set') {
      const set = body.template_set || {};
      const record = {
        created_at: nowIso(),
        updated_at: nowIso(),
        name: String(set.name || '').trim(),
        kind: String(set.kind || '').trim(),
        category: set.category ? String(set.category).trim() : null,
        description: set.description ? String(set.description).trim() : null,
        is_active: set.is_active !== false
      };

      if (!record.name || !record.kind) {
        return res.status(400).json({ ok: false, error: 'template_set requires name and kind' });
      }

      const { data, error } = await supabase
        .from('crm_template_sets')
        .insert(record)
        .select('*')
        .single();

      if (error) return res.status(500).json({ ok: false, error: error.message || 'Insert failed' });

      await audit({
        action: 'template_set.create',
        entity_type: 'crm_template_sets',
        entity_id: data.template_set_id,
        details: pick(record, ['name', 'kind', 'category']),
        ip,
        userAgent
      });

      return res.status(201).json({ ok: true, template_set: data });
    }

    if (action === 'create_version') {
      const template_set_id = String(body.template_set_id || '').trim();
      const version = body.version || {};
      if (!template_set_id) return res.status(400).json({ ok: false, error: 'Missing template_set_id' });

      const { data: latest } = await supabase
        .from('crm_template_versions')
        .select('version_number')
        .eq('template_set_id', template_set_id)
        .order('version_number', { ascending: false })
        .limit(1)
        .maybeSingle();

      const nextVersionNumber = (latest?.version_number || 0) + 1;

      const record = {
        template_set_id,
        version_number: nextVersionNumber,
        channel: String(version.channel || '').trim(),
        subject: version.subject != null ? String(version.subject) : null,
        text_body: version.text_body != null ? String(version.text_body) : null,
        html_body: version.html_body != null ? String(version.html_body) : null,
        variables: Array.isArray(version.variables) ? version.variables : [],
        is_active: version.is_active !== false
      };

      if (!record.channel) return res.status(400).json({ ok: false, error: 'version requires channel (sms|email)' });

      const { data, error } = await supabase
        .from('crm_template_versions')
        .insert(record)
        .select('*')
        .single();

      if (error) return res.status(500).json({ ok: false, error: error.message || 'Insert failed' });

      await audit({
        action: 'template_version.create',
        entity_type: 'crm_template_versions',
        entity_id: data.template_version_id,
        details: { template_set_id, version_number: nextVersionNumber, channel: record.channel },
        ip,
        userAgent
      });

      return res.status(201).json({ ok: true, version: data });
    }

    return res.status(400).json({ ok: false, error: 'Unknown action' });
  }

  // PATCH /api/templates { template_set_id?, template_version_id?, patch: {...} }
  if (req.method === 'PATCH') {
    const body = req.body || {};

    const template_set_id = body.template_set_id ? String(body.template_set_id).trim() : null;
    const template_version_id = body.template_version_id ? String(body.template_version_id).trim() : null;

    if (!template_set_id && !template_version_id) {
      return res.status(400).json({ ok: false, error: 'Provide template_set_id or template_version_id' });
    }

    const patch = body.patch && typeof body.patch === 'object' ? body.patch : {};

    if (template_set_id) {
      const record = {
        updated_at: nowIso(),
        ...(patch.name != null ? { name: String(patch.name).trim() } : {}),
        ...(patch.category !== undefined ? { category: patch.category ? String(patch.category).trim() : null } : {}),
        ...(patch.description !== undefined ? { description: patch.description ? String(patch.description).trim() : null } : {}),
        ...(patch.is_active !== undefined ? { is_active: !!patch.is_active } : {})
      };

      const { data, error } = await supabase
        .from('crm_template_sets')
        .update(record)
        .eq('template_set_id', template_set_id)
        .select('*')
        .single();

      if (error) return res.status(500).json({ ok: false, error: error.message || 'Update failed' });

      await audit({
        action: 'template_set.update',
        entity_type: 'crm_template_sets',
        entity_id: template_set_id,
        details: record,
        ip,
        userAgent
      });

      return res.status(200).json({ ok: true, template_set: data });
    }

    // template version patch
    const record = {
      ...(patch.subject !== undefined ? { subject: patch.subject != null ? String(patch.subject) : null } : {}),
      ...(patch.text_body !== undefined ? { text_body: patch.text_body != null ? String(patch.text_body) : null } : {}),
      ...(patch.html_body !== undefined ? { html_body: patch.html_body != null ? String(patch.html_body) : null } : {}),
      ...(patch.variables !== undefined ? { variables: Array.isArray(patch.variables) ? patch.variables : [] } : {}),
      ...(patch.is_active !== undefined ? { is_active: !!patch.is_active } : {})
    };

    const { data, error } = await supabase
      .from('crm_template_versions')
      .update(record)
      .eq('template_version_id', template_version_id)
      .select('*')
      .single();

    if (error) return res.status(500).json({ ok: false, error: error.message || 'Update failed' });

    await audit({
      action: 'template_version.update',
      entity_type: 'crm_template_versions',
      entity_id: template_version_id,
      details: record,
      ip,
      userAgent
    });

    return res.status(200).json({ ok: true, version: data });
  }

  return res.status(405).json({ ok: false, error: 'Method not allowed' });
}
