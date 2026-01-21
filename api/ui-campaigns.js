import { applyCors } from './_lib/cors.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';
import { requireResourceOpsToken } from './_lib/auth.js';

function safeString(v) {
  return v === null || v === undefined ? '' : String(v);
}

function toId(v) {
  const s = safeString(v).trim();
  return s ? s : null;
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'GET,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();

  const auth = requireResourceOpsToken(req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });

  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  const supabase = getSupabaseServiceClient();

  try {
    const campaign_id = toId(req.query?.campaign_id);

    if (!campaign_id) {
      const { data, error } = await supabase
        .from('crm_campaigns')
        .select('campaign_id, name, status, triggers, targeting, settings, created_at, updated_at')
        .order('updated_at', { ascending: false })
        .limit(200);

      if (error) return res.status(500).json({ ok: false, error: error.message || 'Query failed' });

      return res.status(200).json({ ok: true, campaigns: data || [] });
    }

    const { data: campaign, error: campaignErr } = await supabase
      .from('crm_campaigns')
      .select('*')
      .eq('campaign_id', campaign_id)
      .single();

    if (campaignErr || !campaign) return res.status(404).json({ ok: false, error: 'Not found' });

    const { data: steps, error: stepsErr } = await supabase
      .from('crm_campaign_steps')
      .select('*')
      .eq('campaign_id', campaign_id)
      .order('step_index', { ascending: true });

    if (stepsErr) return res.status(500).json({ ok: false, error: stepsErr.message || 'Steps query failed' });

    const templateIds = Array.from(
      new Set(
        (steps || [])
          .map((s) => toId(s?.template_version_id))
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
  } catch (e) {
    console.error('[ui-campaigns] error', e);
    return res.status(500).json({ ok: false, error: e.message || 'Internal error' });
  }
}
