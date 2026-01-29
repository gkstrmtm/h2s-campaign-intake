import { applyCors } from './_lib/cors.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';
import { requireCrmDevAuth } from './_lib/auth.js';
import { getClientIp } from './_lib/request.js';
import { audit, nowIso } from './_lib/crm.js';

function safeJson(value, fallback) {
  if (value && typeof value === 'object') return value;
  return fallback;
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'GET,POST,PATCH,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();

  const auth = requireCrmDevAuth(req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });

  const supabase = getSupabaseServiceClient();
  const ip = getClientIp(req);
  const userAgent = req.headers['user-agent'] || null;

  // GET /api/campaigns?campaign_id=...
  if (req.method === 'GET') {
    const campaign_id = String(req.query?.campaign_id || '').trim();

    if (campaign_id) {
      const { data: campaign, error } = await supabase
        .from('crm_campaigns')
        .select('*')
        .eq('campaign_id', campaign_id)
        .single();

      if (error || !campaign) return res.status(404).json({ ok: false, error: 'Not found' });

      const { data: steps } = await supabase
        .from('crm_campaign_steps')
        .select('*')
        .eq('campaign_id', campaign_id)
        .order('step_index', { ascending: true });

      const templateIds = Array.from(
        new Set(
          (steps || [])
            .map((s) => (s?.template_version_id ? String(s.template_version_id).trim() : ''))
            .filter(Boolean)
        )
      );

      let templates_by_id = {};
      if (templateIds.length) {
        const { data: templates, error: tmplErr } = await supabase
          .from('crm_template_versions')
          .select('template_version_id, template_set_id, version_number, channel, subject, text_body, html_body, variables, is_active, created_at')
          .in('template_version_id', templateIds);

        if (tmplErr) return res.status(500).json({ ok: false, error: tmplErr.message || 'Template query failed' });

        templates_by_id = (templates || []).reduce((acc, t) => {
          acc[String(t.template_version_id)] = t;
          return acc;
        }, {});
      }

      return res.status(200).json({ ok: true, campaign, steps: steps || [], templates_by_id });
    }

    const status = req.query?.status ? String(req.query.status) : null;
    let q = supabase.from('crm_campaigns').select('*').order('updated_at', { ascending: false }).limit(200);
    if (status) q = q.eq('status', status);

    const { data, error } = await q;
    if (error) return res.status(500).json({ ok: false, error: error.message || 'Campaign list query failed' });
    return res.status(200).json({ ok: true, campaigns: data || [] });
  }

  // POST /api/campaigns { action: 'create_campaign' | 'add_step' | 'delete_step' | 'duplicate_campaign', ... }
  if (req.method === 'POST') {
    const body = req.body || {};
    const action = String(body.action || '').trim();

    if (action === 'create_campaign') {
      const c = body.campaign || {};
      const record = {
        created_at: nowIso(),
        updated_at: nowIso(),
        name: String(c.name || '').trim(),
        status: String(c.status || 'draft'),
        triggers: Array.isArray(c.triggers) ? c.triggers : [],
        targeting: safeJson(c.targeting, {}),
        settings: safeJson(c.settings, {})
      };

      if (!record.name) return res.status(400).json({ ok: false, error: 'campaign requires name' });

      const { data, error } = await supabase
        .from('crm_campaigns')
        .insert(record)
        .select('*')
        .single();

      if (error) return res.status(500).json({ ok: false, error: error.message || 'Insert failed' });

      await audit({
        action: 'campaign.create',
        entity_type: 'crm_campaigns',
        entity_id: data.campaign_id,
        details: { name: record.name, status: record.status },
        ip,
        userAgent
      });

      return res.status(201).json({ ok: true, campaign: data });
    }

    if (action === 'add_step') {
      const campaign_id = String(body.campaign_id || '').trim();
      const step = body.step || {};
      if (!campaign_id) return res.status(400).json({ ok: false, error: 'Missing campaign_id' });

      const { data: last } = await supabase
        .from('crm_campaign_steps')
        .select('step_index')
        .eq('campaign_id', campaign_id)
        .order('step_index', { ascending: false })
        .limit(1)
        .maybeSingle();

      const nextIndex = (last?.step_index || 0) + 1;

      const record = {
        campaign_id,
        step_index: nextIndex,
        name: step.name ? String(step.name).trim() : null,
        channel: String(step.channel || '').trim(),
        template_version_id: step.template_version_id ? String(step.template_version_id).trim() : null,
        schedule_mode: String(step.schedule_mode || 'relative'),
        send_at: step.send_at ? new Date(step.send_at).toISOString() : null,
        delay_seconds: Number.isFinite(Number(step.delay_seconds)) ? Number(step.delay_seconds) : null,
        condition: safeJson(step.condition, {}),
        is_active: step.is_active !== false
      };

      if (!record.channel) return res.status(400).json({ ok: false, error: 'step requires channel (sms|email)' });
      if (!['instant', 'at_datetime', 'relative'].includes(record.schedule_mode)) {
        return res.status(400).json({ ok: false, error: 'Invalid schedule_mode' });
      }

      const { data, error } = await supabase
        .from('crm_campaign_steps')
        .insert(record)
        .select('*')
        .single();

      if (error) return res.status(500).json({ ok: false, error: error.message || 'Insert failed' });

      await supabase
        .from('crm_campaigns')
        .update({ updated_at: nowIso() })
        .eq('campaign_id', campaign_id);

      await audit({
        action: 'campaign_step.add',
        entity_type: 'crm_campaign_steps',
        entity_id: data.campaign_step_id,
        details: { campaign_id, step_index: nextIndex, channel: record.channel },
        ip,
        userAgent
      });

      return res.status(201).json({ ok: true, step: data });
    }

    if (action === 'delete_step') {
      const campaign_step_id = String(body.campaign_step_id || '').trim();
      if (!campaign_step_id) return res.status(400).json({ ok: false, error: 'Missing campaign_step_id' });

      const { data: existing, error: findErr } = await supabase
        .from('crm_campaign_steps')
        .select('campaign_step_id,campaign_id,step_index,channel')
        .eq('campaign_step_id', campaign_step_id)
        .maybeSingle();

      if (findErr) return res.status(500).json({ ok: false, error: findErr.message || 'Lookup failed' });
      if (!existing) return res.status(404).json({ ok: false, error: 'Not found' });

      const campaign_id = String(existing.campaign_id);

      const { error: delErr } = await supabase
        .from('crm_campaign_steps')
        .delete()
        .eq('campaign_step_id', campaign_step_id);

      if (delErr) return res.status(500).json({ ok: false, error: delErr.message || 'Delete failed' });

      // Reindex remaining steps to avoid gaps (step_index is used for ordering).
      const { data: remaining, error: listErr } = await supabase
        .from('crm_campaign_steps')
        .select('campaign_step_id,step_index')
        .eq('campaign_id', campaign_id)
        .order('step_index', { ascending: true });

      if (listErr) return res.status(500).json({ ok: false, error: listErr.message || 'Reindex query failed' });

      let nextIndex = 1;
      for (const s of remaining || []) {
        const desired = nextIndex;
        nextIndex++;
        if (Number(s.step_index) === desired) continue;
        // eslint-disable-next-line no-await-in-loop
        await supabase
          .from('crm_campaign_steps')
          .update({ step_index: desired })
          .eq('campaign_step_id', s.campaign_step_id);
      }

      await supabase
        .from('crm_campaigns')
        .update({ updated_at: nowIso() })
        .eq('campaign_id', campaign_id);

      await audit({
        action: 'campaign_step.delete',
        entity_type: 'crm_campaign_steps',
        entity_id: campaign_step_id,
        details: { campaign_id, step_index: existing.step_index, channel: existing.channel },
        ip,
        userAgent
      });

      return res.status(200).json({ ok: true, deleted: { campaign_step_id, campaign_id }, remaining_count: (remaining || []).length });
    }

    if (action === 'duplicate_campaign') {
      const campaign_id = String(body.campaign_id || '').trim();
      if (!campaign_id) return res.status(400).json({ ok: false, error: 'Missing campaign_id' });

      const { data: campaign } = await supabase
        .from('crm_campaigns')
        .select('*')
        .eq('campaign_id', campaign_id)
        .single();

      if (!campaign) return res.status(404).json({ ok: false, error: 'Not found' });

      const { data: steps } = await supabase
        .from('crm_campaign_steps')
        .select('*')
        .eq('campaign_id', campaign_id)
        .order('step_index', { ascending: true });

      const clone = {
        created_at: nowIso(),
        updated_at: nowIso(),
        name: `${campaign.name} (Copy)`,
        status: 'draft',
        triggers: campaign.triggers || [],
        targeting: campaign.targeting || {},
        settings: campaign.settings || {}
      };

      const { data: created, error: createErr } = await supabase
        .from('crm_campaigns')
        .insert(clone)
        .select('*')
        .single();

      if (createErr) return res.status(500).json({ ok: false, error: createErr.message || 'Duplicate failed' });

      for (const s of steps || []) {
        await supabase.from('crm_campaign_steps').insert({
          campaign_id: created.campaign_id,
          step_index: s.step_index,
          name: s.name,
          channel: s.channel,
          template_version_id: s.template_version_id,
          schedule_mode: s.schedule_mode,
          send_at: s.send_at,
          delay_seconds: s.delay_seconds,
          condition: s.condition || {},
          is_active: s.is_active
        });
      }

      await audit({
        action: 'campaign.duplicate',
        entity_type: 'crm_campaigns',
        entity_id: created.campaign_id,
        details: { from_campaign_id: campaign_id },
        ip,
        userAgent
      });

      return res.status(201).json({ ok: true, campaign: created });
    }

    return res.status(400).json({ ok: false, error: 'Unknown action' });
  }

  // PATCH /api/campaigns { campaign_id, patch } OR { campaign_step_id, patch }
  if (req.method === 'PATCH') {
    const body = req.body || {};

    const campaign_id = body.campaign_id ? String(body.campaign_id).trim() : null;
    const campaign_step_id = body.campaign_step_id ? String(body.campaign_step_id).trim() : null;

    if (!campaign_id && !campaign_step_id) {
      return res.status(400).json({ ok: false, error: 'Provide campaign_id or campaign_step_id' });
    }

    const patch = body.patch && typeof body.patch === 'object' ? body.patch : {};

    if (campaign_id) {
      const record = {
        updated_at: nowIso(),
        ...(patch.name !== undefined ? { name: String(patch.name || '').trim() } : {}),
        ...(patch.status !== undefined ? { status: String(patch.status || '').trim() } : {}),
        ...(patch.triggers !== undefined ? { triggers: Array.isArray(patch.triggers) ? patch.triggers : [] } : {}),
        ...(patch.targeting !== undefined ? { targeting: safeJson(patch.targeting, {}) } : {}),
        ...(patch.settings !== undefined ? { settings: safeJson(patch.settings, {}) } : {})
      };

      const { data, error } = await supabase
        .from('crm_campaigns')
        .update(record)
        .eq('campaign_id', campaign_id)
        .select('*')
        .single();

      if (error) return res.status(500).json({ ok: false, error: error.message || 'Update failed' });

      await audit({
        action: 'campaign.update',
        entity_type: 'crm_campaigns',
        entity_id: campaign_id,
        details: record,
        ip,
        userAgent
      });

      return res.status(200).json({ ok: true, campaign: data });
    }

    const record = {
      ...(patch.name !== undefined ? { name: patch.name ? String(patch.name).trim() : null } : {}),
      ...(patch.channel !== undefined ? { channel: String(patch.channel || '').trim() } : {}),
      ...(patch.template_version_id !== undefined
        ? { template_version_id: patch.template_version_id ? String(patch.template_version_id).trim() : null }
        : {}),
      ...(patch.schedule_mode !== undefined ? { schedule_mode: String(patch.schedule_mode || 'relative') } : {}),
      ...(patch.send_at !== undefined ? { send_at: patch.send_at ? new Date(patch.send_at).toISOString() : null } : {}),
      ...(patch.delay_seconds !== undefined
        ? { delay_seconds: Number.isFinite(Number(patch.delay_seconds)) ? Number(patch.delay_seconds) : null }
        : {}),
      ...(patch.condition !== undefined ? { condition: safeJson(patch.condition, {}) } : {}),
      ...(patch.is_active !== undefined ? { is_active: !!patch.is_active } : {})
    };

    if (record.channel !== undefined && !record.channel) {
      return res.status(400).json({ ok: false, error: 'channel cannot be empty' });
    }

    const { data, error } = await supabase
      .from('crm_campaign_steps')
      .update(record)
      .eq('campaign_step_id', campaign_step_id)
      .select('*')
      .single();

    if (error) return res.status(500).json({ ok: false, error: error.message || 'Update failed' });

    await audit({
      action: 'campaign_step.update',
      entity_type: 'crm_campaign_steps',
      entity_id: campaign_step_id,
      details: record,
      ip,
      userAgent
    });

    return res.status(200).json({ ok: true, step: data });
  }

  return res.status(405).json({ ok: false, error: 'Method not allowed' });
}
