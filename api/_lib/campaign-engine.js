import { getSupabaseServiceClient } from './supabase.js';
import { audit, nowIso, renderVars, upsertContact } from './crm.js';

function parseIsoOrNow(value) {
  if (!value) return new Date();
  const d = new Date(value);
  return Number.isFinite(d.getTime()) ? d : new Date();
}

function computeScheduledAt({ step, occurredAt }) {
  const mode = String(step.schedule_mode || 'relative');
  if (mode === 'instant') return new Date();
  if (mode === 'at_datetime' && step.send_at) {
    const d = new Date(step.send_at);
    if (Number.isFinite(d.getTime())) return d;
    return new Date();
  }

  const delaySeconds = Number.isFinite(Number(step.delay_seconds)) ? Number(step.delay_seconds) : 0;
  return new Date(occurredAt.getTime() + delaySeconds * 1000);
}

async function contactHasTags(supabase, contactId, requiredTagKeys = []) {
  if (!requiredTagKeys.length) return true;

  const { data } = await supabase
    .from('crm_contact_tags')
    .select('crm_tags(unique_key)')
    .eq('contact_id', contactId);

  const present = new Set((data || []).map((r) => r.crm_tags?.unique_key).filter(Boolean));
  return requiredTagKeys.every((k) => present.has(k));
}

async function campaignMatchesTargeting(supabase, campaign, contact) {
  const targeting = campaign.targeting && typeof campaign.targeting === 'object' ? campaign.targeting : {};
  const requiredTags = Array.isArray(targeting.required_tags)
    ? targeting.required_tags
    : (Array.isArray(targeting.tags) ? targeting.tags : []);
  const stages = Array.isArray(targeting.lifecycle_stages)
    ? targeting.lifecycle_stages
    : (Array.isArray(targeting.lifecycle_stage) ? targeting.lifecycle_stage : []);

  if (stages.length && !stages.includes(String(contact.lifecycle_stage || 'lead'))) return false;
  if (requiredTags.length) {
    const ok = await contactHasTags(supabase, contact.contact_id, requiredTags);
    if (!ok) return false;
  }

  return true;
}

export function matchCampaignTrigger(campaign, { event_type, source, payload } = {}) {
  const triggers = Array.isArray(campaign?.triggers) ? campaign.triggers : [];
  const evt = String(event_type || '').trim();
  const src = String(source || '').trim();
  const pay = payload && typeof payload === 'object' ? payload : {};

  function payloadString(key) {
    const v = pay[key];
    return v === null || v === undefined ? '' : String(v).trim();
  }

  function matchesOne(trigger) {
    if (typeof trigger === 'string') {
      return { ok: String(trigger).trim() === evt, start_step_index: 1 };
    }

    if (!trigger || typeof trigger !== 'object') return { ok: false, start_step_index: 1 };

    const trigEvent = String(trigger.event_type || trigger.event || '').trim();
    if (!trigEvent || trigEvent !== evt) return { ok: false, start_step_index: 1 };

    const trigSource = String(trigger.source || trigger.front_end || '').trim();
    if (trigSource && trigSource !== src) return { ok: false, start_step_index: 1 };

    const conditions = (trigger.conditions && typeof trigger.conditions === 'object')
      ? trigger.conditions
      : ((trigger.match && typeof trigger.match === 'object') ? trigger.match : {});
    const expectedTable = String(conditions.intake_table || conditions.table || '').trim();
    const expectedForm = String(conditions.intake_form || conditions.form_key || conditions.form || '').trim();
    const expectedTagKey = String(conditions.tag_key || conditions.tag_unique_key || conditions.tag || '').trim();
    const expectedTagId = String(conditions.tag_id || '').trim();

    if (expectedTable) {
      const actual = payloadString('intake_table') || payloadString('table') || payloadString('source_table');
      if (actual !== expectedTable) return { ok: false, start_step_index: 1 };
    }

    if (expectedForm) {
      const actual = payloadString('intake_form') || payloadString('form_key') || payloadString('form');
      if (actual !== expectedForm) return { ok: false, start_step_index: 1 };
    }

    if (expectedTagKey) {
      const actual = payloadString('tag_key') || payloadString('tag_unique_key') || payloadString('tag');
      if (actual !== expectedTagKey) return { ok: false, start_step_index: 1 };
    }

    if (expectedTagId) {
      const actual = payloadString('tag_id');
      if (actual !== expectedTagId) return { ok: false, start_step_index: 1 };
    }

    const start = Number.isFinite(Number(trigger.start_step_index)) ? Number(trigger.start_step_index) : 1;
    return { ok: true, start_step_index: Math.max(1, start) };
  }

  for (const t of triggers) {
    const m = matchesOne(t);
    if (m.ok) return m;
  }

  return { ok: false, start_step_index: 1 };
}

async function processEventForExistingContact({
  supabase,
  event_type,
  source,
  payload,
  contact,
  occurredAt,
  idempotency_key,
  base_url,
  ip,
  userAgent,
  actor_type,
  actor_id,
  insertedEvent
} = {}) {
  const evt = String(event_type || '').trim();
  const eventRow = {
    occurred_at: occurredAt.toISOString(),
    contact_id: contact.contact_id,
    event_type: evt,
    source: source ? String(source).slice(0, 120) : null,
    idempotency_key: idempotency_key ? String(idempotency_key).trim() : null,
    payload: payload && typeof payload === 'object' ? payload : {}
  };

  let inserted = insertedEvent || null;
  if (!inserted) {
    const { data: created, error: eventErr } = await supabase.from('crm_events').insert(eventRow).select('*').single();
    if (eventErr) {
      const msg = String(eventErr.message || 'Event insert failed');
      const code = String(eventErr.code || '');
      if (msg.toLowerCase().includes('duplicate') || code.includes('23505')) {
        return { ok: true, deduped: true, contact_id: contact.contact_id };
      }
      return { ok: false, error: msg };
    }
    inserted = created;
  }

  const { data: campaigns } = await supabase
    .from('crm_campaigns')
    .select('*')
    .eq('status', 'active')
    .limit(200);

  const matching = [];
  for (const campaign of campaigns || []) {
    const match = matchCampaignTrigger(campaign, { event_type: evt, source: eventRow.source || '', payload: eventRow.payload || {} });
    if (!match.ok) continue;
    const ok = await campaignMatchesTargeting(supabase, campaign, contact);
    if (!ok) continue;
    matching.push({ campaign, start_step_index: match.start_step_index || 1 });
  }

  const enrollments = [];

  for (const item of matching) {
    const campaign = item.campaign;
    const startStepIndex = Number.isFinite(Number(item.start_step_index)) ? Number(item.start_step_index) : 1;

    const { data: existingEnrollment } = await supabase
      .from('crm_campaign_enrollments')
      .select('*')
      .eq('campaign_id', campaign.campaign_id)
      .eq('contact_id', contact.contact_id)
      .maybeSingle();

    const enrollment = existingEnrollment
      ? existingEnrollment
      : (
          await supabase
            .from('crm_campaign_enrollments')
            .insert({
              campaign_id: campaign.campaign_id,
              contact_id: contact.contact_id,
              status: 'active',
              enrolled_at: occurredAt.toISOString(),
              last_event_id: inserted.event_id,
              current_step_index: Math.max(0, startStepIndex - 1),
              updated_at: nowIso()
            })
            .select('*')
            .single()
        ).data;

    if (!enrollment) continue;

    const { data: step } = await supabase
      .from('crm_campaign_steps')
      .select('*')
      .eq('campaign_id', campaign.campaign_id)
      .eq('step_index', startStepIndex)
      .eq('is_active', true)
      .maybeSingle();

    if (!step) {
      enrollments.push({ campaign_id: campaign.campaign_id, enrollment_id: enrollment.enrollment_id, scheduled: false, reason: `no_step_${startStepIndex}` });
      continue;
    }

    let subject = null;
    let text_body = null;
    let html_body = null;

    if (step.template_version_id) {
      const { data: tv } = await supabase
        .from('crm_template_versions')
        .select('*')
        .eq('template_version_id', step.template_version_id)
        .eq('is_active', true)
        .maybeSingle();

      if (tv) {
        const first = String(contact.first_name || '').trim();
        const last = String(contact.last_name || '').trim();
        const full = (first + ' ' + last).trim();
        const attrs = contact.attributes && typeof contact.attributes === 'object' ? contact.attributes : {};
        const custom = attrs.custom_vars && typeof attrs.custom_vars === 'object' ? attrs.custom_vars : {};
        const vars = Object.assign({}, custom, {
          first_name: first,
          last_name: last,
          full_name: full,
          name: full || first || last,
          email: contact.email || '',
          phone: contact.phone_e164 || '',
          base_url: base_url || ''
        });

        subject = tv.subject ? renderVars(tv.subject, vars) : null;
        text_body = tv.text_body ? renderVars(tv.text_body, vars) : null;
        html_body = tv.html_body ? renderVars(tv.html_body, vars) : null;
      }
    }

    const scheduledAt = computeScheduledAt({ step, occurredAt });

    const outbox = {
      contact_id: contact.contact_id,
      campaign_id: campaign.campaign_id,
      campaign_step_id: step.campaign_step_id,
      enrollment_id: enrollment.enrollment_id,
      channel: step.channel,
      to_phone_e164: step.channel === 'sms' ? contact.phone_e164 : null,
      to_email: step.channel === 'email' ? contact.email : null,
      subject,
      text_body,
      html_body,
      scheduled_at: scheduledAt.toISOString(),
      status: 'queued',
      idempotency_key: idempotency_key ? `${idempotency_key}:campaign:${campaign.campaign_id}:step:${startStepIndex}` : null
    };

    await supabase.from('crm_message_outbox').insert(outbox);

    enrollments.push({
      campaign_id: campaign.campaign_id,
      enrollment_id: enrollment.enrollment_id,
      scheduled: true,
      scheduled_at: outbox.scheduled_at,
      start_step_index: startStepIndex
    });

    await audit({
      action: 'campaign.enroll',
      entity_type: 'crm_campaign_enrollments',
      entity_id: enrollment.enrollment_id,
      details: { campaign_id: campaign.campaign_id, event_type: evt, start_step_index: startStepIndex },
      ip,
      userAgent,
      actor_type,
      actor_id
    });
  }

  return { ok: true, contact_id: contact.contact_id, event_id: inserted?.event_id || null, enrollments };
}

export async function ingestCrmEventForContactId({
  contact_id,
  event_type,
  source,
  payload,
  occurred_at,
  idempotency_key,
  base_url,
  ip,
  userAgent,
  actor_type = 'system',
  actor_id = 'api'
} = {}) {
  const supabase = getSupabaseServiceClient();
  const contactId = String(contact_id || '').trim();
  if (!contactId) return { ok: false, error: 'Missing contact_id' };

  const { data: contact } = await supabase
    .from('crm_contacts')
    .select('*')
    .eq('contact_id', contactId)
    .single();

  if (!contact) return { ok: false, error: 'Contact not found' };

  const occurredAt = parseIsoOrNow(occurred_at);
  return processEventForExistingContact({
    supabase,
    event_type,
    source,
    payload,
    contact,
    occurredAt,
    idempotency_key,
    base_url,
    ip,
    userAgent,
    actor_type,
    actor_id
  });
}

export async function ingestCrmEvent({
  event_type,
  source,
  payload,
  contact,
  occurred_at,
  idempotency_key,
  base_url,
  ip,
  userAgent,
  actor_type = 'system',
  actor_id = 'api'
} = {}) {
  const supabase = getSupabaseServiceClient();

  const evt = String(event_type || '').trim();
  if (!evt) return { ok: false, error: 'Missing event_type' };

  const occurredAt = parseIsoOrNow(occurred_at);

  const up = await upsertContact({ contact: contact || {}, ip, userAgent });
  if (!up.ok) return { ok: false, error: up.error || 'Invalid contact' };

  const savedContact = up.contact;

  return processEventForExistingContact({
    supabase,
    event_type: evt,
    source,
    payload,
    contact: savedContact,
    occurredAt,
    idempotency_key,
    base_url,
    ip,
    userAgent,
    actor_type,
    actor_id
  });
}
