import { applyCors } from './_lib/cors.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';
import { requireResourceOpsToken } from './_lib/auth.js';
import { getClientIp } from './_lib/request.js';
import { audit, nowIso } from './_lib/crm.js';

function safeString(v) {
  return v === null || v === undefined ? '' : String(v);
}

function parseTimeGroupToDelaySeconds(timeGroup) {
  const key = safeString(timeGroup).trim();
  if (key === 'instant') return { schedule_mode: 'instant', delay_seconds: null };
  const m = /^d(\d+)$/.exec(key);
  if (!m) return { schedule_mode: 'relative', delay_seconds: 0 };
  const days = Number(m[1]);
  if (!Number.isFinite(days) || days < 1) return { schedule_mode: 'relative', delay_seconds: 0 };
  return { schedule_mode: 'relative', delay_seconds: days * 24 * 60 * 60 };
}

function stepSortKey(step, originalIndex) {
  const tg = safeString(step?.time_group).trim();
  const info = parseTimeGroupToDelaySeconds(tg);
  const delay = info.delay_seconds === null ? 0 : info.delay_seconds;
  return { delay, originalIndex };
}

function channelForTemplate(step) {
  const ch = safeString(step?.channel).trim();
  if (ch === 'sms' || ch === 'email') return ch;
  return null;
}

async function findCampaignByPublishKey(supabase, publishKey) {
  const { data, error } = await supabase
    .from('crm_campaigns')
    .select('*')
    .contains('settings', { publish_key: publishKey })
    .limit(1);

  if (error) return null;
  return (data || [])[0] || null;
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'POST,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();

  const auth = requireResourceOpsToken(req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });

  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  const ip = getClientIp(req);
  const userAgent = req.headers['user-agent'] || null;
  const supabase = getSupabaseServiceClient();

  try {
    const body = req.body || {};
    const experience = body.experience || {};
    const journey = body.journey || {};

    const expId = safeString(experience.id).trim();
    const expSlug = safeString(experience.slug).trim();
    const journeyId = safeString(journey.id).trim();
    const journeyName = safeString(journey.name).trim();

    if (!expId || !journeyId || !journeyName) {
      return res.status(400).json({ ok: false, error: 'Missing required fields: experience.id, journey.id, journey.name' });
    }

    const publishKey = `${expId}::${journeyId}`;

    const triggers = [
      {
        event_type: expSlug ? `experience_started:${expSlug}` : `experience_started:${expId}`
      }
    ];

    const inAppSteps = Array.isArray(journey.steps)
      ? journey.steps
          .filter((s) => safeString(s?.channel).trim() === 'web')
          .map((s) => ({
            id: safeString(s?.id).trim(),
            time_group: safeString(s?.time_group).trim(),
            resource_ref: s?.resource_ref || {},
            content: s?.content || {},
            rules: s?.rules || {},
            safety: s?.safety || {}
          }))
      : [];

    const settings = {
      publish_key: publishKey,
      experience: { id: expId, slug: expSlug },
      journey: { id: journeyId, name: journeyName },
      in_app_steps: inAppSteps,
      source: 'resource-ops'
    };

    const desiredStatus = safeString(journey.status).trim() || 'active';

    let campaign = await findCampaignByPublishKey(supabase, publishKey);

    if (campaign) {
      const { data, error } = await supabase
        .from('crm_campaigns')
        .update({
          updated_at: nowIso(),
          name: expSlug ? `${expSlug}: ${journeyName}` : journeyName,
          status: desiredStatus,
          triggers,
          targeting: campaign.targeting || {},
          settings: { ...(campaign.settings || {}), ...settings }
        })
        .eq('campaign_id', campaign.campaign_id)
        .select('*')
        .single();

      if (error) return res.status(500).json({ ok: false, error: error.message || 'Failed to update campaign' });
      campaign = data;

      await audit({
        action: 'journey.publish.update_campaign',
        entity_type: 'crm_campaigns',
        entity_id: campaign.campaign_id,
        details: { publish_key: publishKey, experience_id: expId, journey_id: journeyId },
        ip,
        userAgent
      });

      // Reset existing steps so publish is declarative.
      await supabase.from('crm_campaign_steps').delete().eq('campaign_id', campaign.campaign_id);
    } else {
      const { data, error } = await supabase
        .from('crm_campaigns')
        .insert({
          created_at: nowIso(),
          updated_at: nowIso(),
          name: expSlug ? `${expSlug}: ${journeyName}` : journeyName,
          status: desiredStatus,
          triggers,
          targeting: {},
          settings
        })
        .select('*')
        .single();

      if (error) return res.status(500).json({ ok: false, error: error.message || 'Failed to create campaign' });
      campaign = data;

      await audit({
        action: 'journey.publish.create_campaign',
        entity_type: 'crm_campaigns',
        entity_id: campaign.campaign_id,
        details: { publish_key: publishKey, experience_id: expId, journey_id: journeyId },
        ip,
        userAgent
      });
    }

    const steps = Array.isArray(journey.steps) ? journey.steps : [];
    const emailSmsSteps = steps
      .map((s, idx) => ({ step: s, idx }))
      .map(({ step, idx }) => ({ step, idx, sort: stepSortKey(step, idx) }))
      .filter(({ step }) => !!channelForTemplate(step))
      .sort((a, b) => {
        if (a.sort.delay !== b.sort.delay) return a.sort.delay - b.sort.delay;
        return a.sort.originalIndex - b.sort.originalIndex;
      });

    const created = [];

    for (let i = 0; i < emailSmsSteps.length; i++) {
      const step = emailSmsSteps[i].step;
      const channel = channelForTemplate(step);
      if (!channel) continue;

      const content = step?.content || {};
      const subject = channel === 'email' ? safeString(content.title).trim() || null : null;
      const text_body = safeString(content.body).trim() || null;

      const setName = `${journeyName} - Step ${i + 1} (${channel})`;

      const { data: templateSet, error: setErr } = await supabase
        .from('crm_template_sets')
        .insert({
          created_at: nowIso(),
          updated_at: nowIso(),
          name: setName,
          kind: 'campaign',
          category: expSlug || null,
          description: `Published from resource-ops (${publishKey})`,
          is_active: true
        })
        .select('*')
        .single();

      if (setErr) return res.status(500).json({ ok: false, error: setErr.message || 'Failed to create template set' });

      const { data: templateVersion, error: verErr } = await supabase
        .from('crm_template_versions')
        .insert({
          template_set_id: templateSet.template_set_id,
          version_number: 1,
          channel,
          subject,
          text_body,
          html_body: null,
          variables: ['first_name'],
          is_active: true
        })
        .select('*')
        .single();

      if (verErr) return res.status(500).json({ ok: false, error: verErr.message || 'Failed to create template version' });

      const sched = parseTimeGroupToDelaySeconds(step?.time_group);

      const condition = {
        rules: step?.rules || {},
        safety: step?.safety || {},
        resource_ref: step?.resource_ref || {},
        link_mode: safeString(content.link_mode).trim() || 'resume',
        direct_url: safeString(content.direct_url).trim() || ''
      };

      const { data: campaignStep, error: stepErr } = await supabase
        .from('crm_campaign_steps')
        .insert({
          campaign_id: campaign.campaign_id,
          step_index: i + 1,
          name: safeString(step?.summary).trim() || null,
          channel,
          template_version_id: templateVersion.template_version_id,
          schedule_mode: sched.schedule_mode,
          send_at: null,
          delay_seconds: sched.delay_seconds,
          condition,
          is_active: true
        })
        .select('*')
        .single();

      if (stepErr) return res.status(500).json({ ok: false, error: stepErr.message || 'Failed to create campaign step' });

      created.push({
        campaign_step_id: campaignStep.campaign_step_id,
        step_index: campaignStep.step_index,
        channel,
        template_version_id: campaignStep.template_version_id
      });
    }

    await audit({
      action: 'journey.publish.complete',
      entity_type: 'crm_campaigns',
      entity_id: campaign.campaign_id,
      details: {
        publish_key: publishKey,
        experience_id: expId,
        journey_id: journeyId,
        created_steps: created.length,
        in_app_steps: inAppSteps.length
      },
      ip,
      userAgent
    });

    return res.status(200).json({
      ok: true,
      publish_key: publishKey,
      campaign_id: campaign.campaign_id,
      created_steps: created,
      in_app_steps: inAppSteps.length
    });
  } catch (err) {
    console.error('[publish-journey] Error:', err);
    return res.status(500).json({ ok: false, error: err.message || 'Internal error' });
  }
}
