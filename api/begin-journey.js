import { applyCors } from './_lib/cors.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';
import { requireCrmDevAuth } from './_lib/auth.js';
import { getBaseUrl, getClientIp } from './_lib/request.js';
import { audit, nowIso, renderVars } from './_lib/crm.js';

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
    const campaign_id = String(body.campaign_id || '').trim();
    const contact_id = String(body.contact_id || '').trim();
    const contact_ids = Array.isArray(body.contact_ids) ? body.contact_ids.map((x) => String(x || '').trim()).filter(Boolean) : [];
    const start_step_index = Number.isFinite(Number(body.start_step_index)) ? Number(body.start_step_index) : 1;
    const occurredAt = parseIsoOrNow(body.occurred_at);
    const mode = String(body.mode || body.enroll_mode || '').trim().toLowerCase();
    const restart = mode === 'restart' || body.restart === true || body.force_reenroll === true;

    if (!campaign_id) return res.status(400).json({ ok: false, error: 'Missing campaign_id' });
    const recipients = contact_id ? [contact_id] : contact_ids;
    if (!recipients.length) return res.status(400).json({ ok: false, error: 'Missing contact_id (or contact_ids[])' });
    if (recipients.length > 200) return res.status(400).json({ ok: false, error: 'Too many contacts (max 200)' });

    const { data: campaign, error: campErr } = await supabase
      .from('crm_campaigns')
      .select('*')
      .eq('campaign_id', campaign_id)
      .single();

    if (campErr || !campaign) return res.status(404).json({ ok: false, error: 'Campaign not found' });

    if (String(campaign.status || '') !== 'active') {
      return res.status(400).json({
        ok: false,
        error: 'Campaign is not active',
        status: String(campaign.status || '')
      });
    }

    const results = [];

    const { data: step } = await supabase
      .from('crm_campaign_steps')
      .select('*')
      .eq('campaign_id', campaign_id)
      .eq('step_index', start_step_index)
      .eq('is_active', true)
      .maybeSingle();

    if (!step) {
      return res.status(404).json({
        ok: false,
        error: 'Start step not found',
        start_step_index
      });
    }

    let templateVersion = null;
    if (step.template_version_id) {
      const { data: tv } = await supabase
        .from('crm_template_versions')
        .select('*')
        .eq('template_version_id', step.template_version_id)
        .eq('is_active', true)
        .maybeSingle();
      templateVersion = tv || null;
    }

    for (const recipientId of recipients) {
      try {
        const { data: contact, error: contactErr } = await supabase
          .from('crm_contacts')
          .select('*')
          .eq('contact_id', recipientId)
          .single();

        if (contactErr || !contact) {
          results.push({ ok: false, contact_id: recipientId, error: 'Contact not found' });
          continue;
        }

        let enrollment = null;
        let hadEnrollment = false;

        const { data: existingEnrollment } = await supabase
          .from('crm_campaign_enrollments')
          .select('*')
          .eq('campaign_id', campaign_id)
          .eq('contact_id', recipientId)
          .maybeSingle();

        if (existingEnrollment) {
          enrollment = existingEnrollment;
          hadEnrollment = true;
        } else {
          const { data: inserted, error: enrollInsertErr } = await supabase
            .from('crm_campaign_enrollments')
            .insert({
              campaign_id,
              contact_id: recipientId,
              status: 'active',
              enrolled_at: occurredAt.toISOString(),
              current_step_index: Math.max(0, start_step_index - 1),
              updated_at: nowIso()
            })
            .select('*')
            .single();

          if (!enrollInsertErr && inserted) {
            enrollment = inserted;
          } else {
            const isUniqueConflict =
              String(enrollInsertErr?.code || '') === '23505' ||
              String(enrollInsertErr?.message || '').toLowerCase().includes('crm_campaign_enrollments_uq');

            if (!isUniqueConflict) {
              results.push({ ok: false, contact_id: recipientId, error: enrollInsertErr?.message || 'Failed to create enrollment' });
              continue;
            }

            const { data: racedEnrollment } = await supabase
              .from('crm_campaign_enrollments')
              .select('*')
              .eq('campaign_id', campaign_id)
              .eq('contact_id', recipientId)
              .maybeSingle();

            if (!racedEnrollment) {
              results.push({ ok: false, contact_id: recipientId, error: 'Failed to create enrollment' });
              continue;
            }
            enrollment = racedEnrollment;
          }
        }

        if (enrollment && restart) {
          await supabase
            .from('crm_campaign_enrollments')
            .update({
              status: 'active',
              enrolled_at: occurredAt.toISOString(),
              current_step_index: Math.max(0, start_step_index - 1),
              updated_at: nowIso()
            })
            .eq('enrollment_id', enrollment.enrollment_id);

          // Cancel any queued messages for this enrollment so restarting is deterministic.
          await supabase
            .from('crm_message_outbox')
            .update({ status: 'skipped', last_error: 'restarted', updated_at: nowIso() })
            .eq('enrollment_id', enrollment.enrollment_id)
            .eq('status', 'queued');
        }

        const { data: existingOutboxAny } = await supabase
          .from('crm_message_outbox')
          .select('*')
          .eq('enrollment_id', enrollment.enrollment_id)
          .eq('campaign_step_id', step.campaign_step_id)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (existingOutboxAny && !restart) {
          const st = String(existingOutboxAny.status || '').toLowerCase();
          const isPending = st === 'queued' || st === 'sending';
          results.push({
            ok: true,
            contact_id: recipientId,
            enrollment_id: enrollment.enrollment_id,
            outbox_id: existingOutboxAny.outbox_id,
            already_enrolled: hadEnrollment,
            already_queued: isPending,
            already_completed: !isPending,
            status: existingOutboxAny.status
          });
          continue;
        }

        let subject = null;
        let text_body = null;
        let html_body = null;

        if (templateVersion) {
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
            email: String(contact.email || ''),
            phone: String(contact.phone_e164 || ''),
            base_url: getBaseUrl(req) || ''
          });

          subject = templateVersion.subject ? renderVars(templateVersion.subject, vars) : null;
          text_body = templateVersion.text_body ? renderVars(templateVersion.text_body, vars) : null;
          html_body = templateVersion.html_body ? renderVars(templateVersion.html_body, vars) : null;
        }

        const scheduledAt = computeScheduledAt({ step, occurredAt });

        const outboxRecord = {
          contact_id: recipientId,
          campaign_id,
          campaign_step_id: step.campaign_step_id,
          enrollment_id: enrollment.enrollment_id,
          channel: step.channel,
          to_phone_e164: step.channel === 'sms' ? contact.phone_e164 : null,
          to_email: step.channel === 'email' ? contact.email : null,
          subject,
          text_body,
          html_body,
          scheduled_at: scheduledAt.toISOString(),
          status: 'queued'
        };

        const { data: createdOutbox, error: outboxErr } = await supabase
          .from('crm_message_outbox')
          .insert(outboxRecord)
          .select('*')
          .single();

        if (outboxErr || !createdOutbox) {
          results.push({ ok: false, contact_id: recipientId, error: outboxErr?.message || 'Failed to queue outbox message' });
          continue;
        }

        await audit({
          action: 'journey.begin',
          entity_type: 'crm_campaign_enrollments',
          entity_id: enrollment.enrollment_id,
          details: {
            campaign_id,
            contact_id: recipientId,
            start_step_index,
            outbox_id: createdOutbox.outbox_id
          },
          ip,
          userAgent,
          actor_type: auth.mode === 'internal' ? 'api_key' : 'system',
          actor_id: auth.mode || 'api'
        });

        const didRestart = !!restart && (hadEnrollment || !!existingOutboxAny);

        results.push({
          ok: true,
          contact_id: recipientId,
          enrollment_id: enrollment.enrollment_id,
          outbox_id: createdOutbox.outbox_id,
          scheduled_at: createdOutbox.scheduled_at,
          restarted: didRestart,
          already_enrolled: hadEnrollment
        });
      } catch (inner) {
        results.push({ ok: false, contact_id: recipientId, error: inner?.message || 'Internal error' });
      }
    }

    const okCount = results.filter((r) => r.ok).length;
    const failCount = results.length - okCount;

    return res.status(failCount ? 207 : 200).json({
      ok: failCount === 0,
      campaign_id,
      start_step_index,
      counts: { total: results.length, ok: okCount, failed: failCount },
      results
    });
  } catch (e) {
    console.error('[begin-journey] error', e);
    return res.status(500).json({ ok: false, error: e.message || 'Internal error' });
  }
}
