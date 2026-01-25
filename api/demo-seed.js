import { applyCors } from './_lib/cors.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';
import { requireCrmDevAuth } from './_lib/auth.js';
import { getClientIp } from './_lib/request.js';
import { audit, nowIso } from './_lib/crm.js';

function safeJson(value, fallback) {
  if (value && typeof value === 'object') return value;
  return fallback;
}

async function ensureTemplateVersion(supabase, {
  set_name,
  channel,
  subject,
  text_body,
  html_body,
  variables
} = {}) {
  const name = String(set_name || '').trim();
  const ch = String(channel || '').trim();

  if (!name) throw new Error('template_set name is required');
  if (!ch) throw new Error('template_version channel is required');

  const { data: existingSet } = await supabase
    .from('crm_template_sets')
    .select('*')
    .eq('name', name)
    .eq('kind', 'campaign')
    .limit(1)
    .maybeSingle();

  let templateSet = existingSet;

  if (!templateSet) {
    const { data: createdSet, error: setErr } = await supabase
      .from('crm_template_sets')
      .insert({
        created_at: nowIso(),
        updated_at: nowIso(),
        name,
        kind: 'campaign',
        category: 'demo',
        description: 'Seeded demo template set',
        is_active: true
      })
      .select('*')
      .single();

    if (setErr) throw new Error(setErr.message || 'Failed to create template set');
    templateSet = createdSet;
  }

  // Prefer latest active version if present; otherwise fall back to latest version.
  const { data: latestActive } = await supabase
    .from('crm_template_versions')
    .select('*')
    .eq('template_set_id', templateSet.template_set_id)
    .eq('is_active', true)
    .order('version_number', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (latestActive && latestActive.template_version_id) {
    return { ok: true, template_set: templateSet, version: latestActive, created: false };
  }

  const { data: latestAny } = await supabase
    .from('crm_template_versions')
    .select('*')
    .eq('template_set_id', templateSet.template_set_id)
    .order('version_number', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (latestAny && latestAny.template_version_id) {
    return { ok: true, template_set: templateSet, version: latestAny, created: false };
  }

  const { data: createdVersion, error: verErr } = await supabase
    .from('crm_template_versions')
    .insert({
      template_set_id: templateSet.template_set_id,
      version_number: 1,
      channel: ch,
      subject: subject != null ? String(subject) : null,
      text_body: text_body != null ? String(text_body) : null,
      html_body: html_body != null ? String(html_body) : null,
      variables: Array.isArray(variables) ? variables : [],
      is_active: true
    })
    .select('*')
    .single();

  if (verErr) throw new Error(verErr.message || 'Failed to create template version');

  return { ok: true, template_set: templateSet, version: createdVersion, created: true };
}

async function ensureCampaign(supabase, { name, status, triggers, targeting, settings } = {}) {
  const nm = String(name || '').trim();
  if (!nm) throw new Error('campaign name is required');

  const { data: existing } = await supabase
    .from('crm_campaigns')
    .select('*')
    .eq('name', nm)
    .limit(5);

  const demoKey = String(settings?.demo_key || '').trim();
  const match = (existing || []).find((c) => {
    const s = safeJson(c?.settings, {});
    if (!demoKey) return String(s?.is_demo || '') === 'true' || s?.is_demo === true;
    return String(s?.demo_key || '').trim() === demoKey;
  });

  if (match) return { ok: true, campaign: match, created: false };

  const record = {
    created_at: nowIso(),
    updated_at: nowIso(),
    name: nm,
    status: String(status || 'active'),
    triggers: Array.isArray(triggers) ? triggers : [],
    targeting: safeJson(targeting, {}),
    settings: safeJson(settings, {})
  };

  const { data: created, error } = await supabase
    .from('crm_campaigns')
    .insert(record)
    .select('*')
    .single();

  if (error) throw new Error(error.message || 'Failed to create campaign');
  return { ok: true, campaign: created, created: true };
}

async function ensureSteps(supabase, campaignId, steps = []) {
  const { data: existingSteps } = await supabase
    .from('crm_campaign_steps')
    .select('*')
    .eq('campaign_id', campaignId)
    .order('step_index', { ascending: true });

  if ((existingSteps || []).length) {
    // Do not modify existing demo journeys once created.
    return { ok: true, created: 0, skipped_existing: true };
  }

  let created = 0;

  for (const s of steps) {
    const record = {
      campaign_id: campaignId,
      step_index: Number(s.step_index),
      name: s.name ? String(s.name) : null,
      channel: String(s.channel),
      template_version_id: s.template_version_id ? String(s.template_version_id) : null,
      schedule_mode: String(s.schedule_mode || 'relative'),
      send_at: s.send_at ? new Date(s.send_at).toISOString() : null,
      delay_seconds: Number.isFinite(Number(s.delay_seconds)) ? Number(s.delay_seconds) : null,
      condition: safeJson(s.condition, {}),
      is_active: s.is_active !== false
    };

    const { error } = await supabase.from('crm_campaign_steps').insert(record);
    if (error) throw new Error(error.message || 'Failed to create campaign step');
    created += 1;
  }

  return { ok: true, created, skipped_existing: false };
}

function demoHtmlEmail({ title, preheader, bodyHtml, ctaText, ctaUrl, footer } = {}) {
  const t = String(title || 'Hello');
  const ph = String(preheader || '');
  const b = String(bodyHtml || '');
  const ctaT = String(ctaText || 'Learn more');
  const ctaU = String(ctaUrl || '{base_url}');
  const f = String(footer || '');

  // Simple, email-client-safe scaffold: tables + inline styles.
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${t}</title>
  </head>
  <body style="margin:0;padding:0;background:#f5f7fb;">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${ph}</div>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background:#f5f7fb;">
      <tr>
        <td align="center" style="padding:24px 12px;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="600" style="max-width:600px;width:100%;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e5e7eb;">
            <tr>
              <td style="padding:18px 20px;background:#0a84ff;color:#ffffff;font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;">
                <div style="font-size:14px;opacity:0.95;">Home2Smart</div>
                <div style="font-size:22px;line-height:1.25;font-weight:700;margin-top:6px;">${t}</div>
              </td>
            </tr>
            <tr>
              <td style="padding:22px 20px;font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#111827;">
                ${b}
                <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:18px;">
                  <tr>
                    <td bgcolor="#111827" style="border-radius:12px;">
                      <a href="${ctaU}" style="display:inline-block;padding:12px 16px;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;">${ctaT}</a>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="padding:16px 20px;background:#f9fafb;color:#6b7280;font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-size:12px;line-height:1.4;">
                ${f || 'Reply to this email if you have questions.'}
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'POST,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();

  const auth = requireCrmDevAuth(req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });

  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  const supabase = getSupabaseServiceClient();
  const ip = getClientIp(req);
  const userAgent = req.headers['user-agent'] || null;

  try {
    const body = req.body || {};
    const action = String(body.action || '').trim() || 'seed_demo_journeys';

    if (action !== 'seed_demo_journeys') {
      return res.status(400).json({ ok: false, error: 'Unknown action' });
    }

    const templates = {
      welcome_sms: {
        set_name: 'DEMO: Welcome SMS',
        channel: 'sms',
        text_body: 'Hey {first_name} — thanks for reaching out to Home2Smart. Want to book a quick 10-min call to go over options? Reply YES and we’ll send times.',
        variables: ['first_name']
      },
      welcome_email: {
        set_name: 'DEMO: Welcome Email (HTML)',
        channel: 'email',
        subject: 'Welcome, {first_name} — quick next steps',
        text_body: 'Hi {first_name},\n\nThanks for reaching out to Home2Smart. Here are a few next steps:\n1) Tell us what you’re trying to solve\n2) We’ll recommend a setup\n3) We can install and support it\n\nReply to this email with your goals and timeline.\n',
        html_body: demoHtmlEmail({
          title: 'Welcome, {first_name}',
          preheader: 'Quick next steps for your smart home project.',
          bodyHtml: '<p style="margin:0 0 12px 0;font-size:14px;line-height:1.55;">Hi <strong>{first_name}</strong>,</p>' +
            '<p style="margin:0 0 12px 0;font-size:14px;line-height:1.55;">Thanks for reaching out to Home2Smart. Here’s the fastest way to get you to a great setup:</p>' +
            '<ol style="margin:0 0 12px 20px;font-size:14px;line-height:1.55;">' +
            '<li>Tell us what you want to automate</li>' +
            '<li>We recommend 2–3 options</li>' +
            '<li>We install + support everything</li>' +
            '</ol>' +
            '<p style="margin:0;font-size:14px;line-height:1.55;">Reply with your goals and timeline and we’ll take it from there.</p>',
          ctaText: 'View options',
          ctaUrl: '{base_url}',
          footer: 'Demo template. Edit anything before going live.'
        }),
        variables: ['first_name', 'base_url']
      },
      followup_sms: {
        set_name: 'DEMO: Follow-up SMS',
        channel: 'sms',
        text_body: 'Hey {first_name} — quick check-in. Still interested in getting this set up? If yes, reply 1) this week 2) next week 3) later.',
        variables: ['first_name']
      },
      quote_email: {
        set_name: 'DEMO: Quote Follow-up Email (HTML)',
        channel: 'email',
        subject: 'Your Home2Smart options — choose what fits',
        text_body: 'Hi {first_name},\n\nHere are a couple options we can do. Reply with A or B and we’ll schedule.\n',
        html_body: demoHtmlEmail({
          title: 'Your options',
          preheader: 'Choose what fits best — A or B.',
          bodyHtml: '<p style="margin:0 0 12px 0;font-size:14px;line-height:1.55;">Hi <strong>{first_name}</strong>,</p>' +
            '<p style="margin:0 0 12px 0;font-size:14px;line-height:1.55;">Here are two popular setups (we can customize):</p>' +
            '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;font-size:14px;">' +
            '<tr><td style="padding:10px 12px;border:1px solid #e5e7eb;"><strong>Option A</strong><br/>Security + Doorbell + Setup</td><td style="padding:10px 12px;border:1px solid #e5e7eb;">Great starter option</td></tr>' +
            '<tr><td style="padding:10px 12px;border:1px solid #e5e7eb;"><strong>Option B</strong><br/>Whole-home + Automation + Support</td><td style="padding:10px 12px;border:1px solid #e5e7eb;">Best experience</td></tr>' +
            '</table>' +
            '<p style="margin:12px 0 0 0;font-size:14px;line-height:1.55;">Reply with <strong>A</strong> or <strong>B</strong> (or tell us your goals) and we’ll schedule.</p>',
          ctaText: 'Reply with A or B',
          ctaUrl: '{base_url}',
          footer: 'Demo template. Edit anything before going live.'
        }),
        variables: ['first_name', 'base_url']
      },
      quote_sms: {
        set_name: 'DEMO: Quote SMS',
        channel: 'sms',
        text_body: 'Hi {first_name} — sent your options by email. Want Option A or B? Reply A/B and we’ll schedule install.',
        variables: ['first_name']
      }
    };

    const createdTemplates = {};
    for (const [k, t] of Object.entries(templates)) {
      const ensured = await ensureTemplateVersion(supabase, t);
      createdTemplates[k] = {
        template_set_id: ensured.template_set.template_set_id,
        template_version_id: ensured.version.template_version_id,
        created: ensured.created
      };
    }

    const demoCampaigns = [
      {
        name: 'DEMO: Welcome Journey (SMS + Email)',
        demo_key: 'demo_welcome_v1',
        steps: [
          { step_index: 1, name: 'Welcome (SMS)', channel: 'sms', schedule_mode: 'instant', template_version_id: createdTemplates.welcome_sms.template_version_id },
          { step_index: 2, name: 'Welcome email (HTML)', channel: 'email', schedule_mode: 'relative', delay_seconds: 60 * 60 * 24, template_version_id: createdTemplates.welcome_email.template_version_id },
          { step_index: 3, name: 'Follow-up (SMS)', channel: 'sms', schedule_mode: 'relative', delay_seconds: 60 * 60 * 24 * 3, template_version_id: createdTemplates.followup_sms.template_version_id }
        ]
      },
      {
        name: 'DEMO: Quote Follow-up (Email + SMS)',
        demo_key: 'demo_quote_followup_v1',
        steps: [
          { step_index: 1, name: 'Options email (HTML)', channel: 'email', schedule_mode: 'instant', template_version_id: createdTemplates.quote_email.template_version_id },
          { step_index: 2, name: 'Quick text follow-up', channel: 'sms', schedule_mode: 'relative', delay_seconds: 60 * 60 * 2, template_version_id: createdTemplates.quote_sms.template_version_id }
        ]
      },
      {
        name: 'DEMO: Multi-step Nurture (Mixed)',
        demo_key: 'demo_nurture_v1',
        steps: [
          { step_index: 1, name: 'Welcome (SMS)', channel: 'sms', schedule_mode: 'instant', template_version_id: createdTemplates.welcome_sms.template_version_id },
          { step_index: 2, name: 'Options email (HTML)', channel: 'email', schedule_mode: 'relative', delay_seconds: 60 * 60 * 8, template_version_id: createdTemplates.quote_email.template_version_id },
          { step_index: 3, name: 'Follow-up (SMS)', channel: 'sms', schedule_mode: 'relative', delay_seconds: 60 * 60 * 24, template_version_id: createdTemplates.followup_sms.template_version_id },
          { step_index: 4, name: 'Welcome email (HTML)', channel: 'email', schedule_mode: 'relative', delay_seconds: 60 * 60 * 24 * 2, template_version_id: createdTemplates.welcome_email.template_version_id },
          { step_index: 5, name: 'Final check-in (SMS)', channel: 'sms', schedule_mode: 'relative', delay_seconds: 60 * 60 * 24 * 5, template_version_id: createdTemplates.followup_sms.template_version_id }
        ]
      }
    ];

    const createdCampaigns = [];

    for (const dc of demoCampaigns) {
      const ensured = await ensureCampaign(supabase, {
        name: dc.name,
        status: 'active',
        triggers: [],
        targeting: {},
        settings: { is_demo: true, demo_key: dc.demo_key, seeded_at: nowIso() }
      });

      const stepsRes = await ensureSteps(supabase, ensured.campaign.campaign_id, dc.steps);

      if (ensured.created) {
        await audit({
          action: 'demo_seed.campaign.create',
          entity_type: 'crm_campaigns',
          entity_id: ensured.campaign.campaign_id,
          details: { name: ensured.campaign.name, demo_key: dc.demo_key },
          ip,
          userAgent
        });
      }

      createdCampaigns.push({
        campaign_id: ensured.campaign.campaign_id,
        name: ensured.campaign.name,
        created: ensured.created,
        steps_created: stepsRes.created,
        steps_skipped_existing: stepsRes.skipped_existing
      });
    }

    return res.status(200).json({
      ok: true,
      templates: createdTemplates,
      campaigns: createdCampaigns
    });
  } catch (e) {
    console.error('[demo-seed] error', e);
    return res.status(500).json({ ok: false, error: e.message || 'Internal error' });
  }
}
