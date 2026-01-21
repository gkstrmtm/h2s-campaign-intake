import sgMail from '@sendgrid/mail';
import { applyCors } from './_lib/cors.js';
import { getClientIp } from './_lib/request.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';
import { requireCrmDevAuth } from './_lib/auth.js';
import { audit, nowIso } from './_lib/crm.js';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function getSendGridReady() {
  const apiKey = process.env.SENDGRID_API_KEY;
  if (!apiKey) return false;
  sgMail.setApiKey(apiKey);
  return true;
}

async function markOutbox(supabase, outbox_id, patch) {
  await supabase
    .from('crm_message_outbox')
    .update({ ...patch, updated_at: nowIso() })
    .eq('outbox_id', outbox_id);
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

  const limit = Math.min(50, Math.max(1, Number(req.body?.limit || 20)));

  // Basic retry policy
  const maxAttempts = Number.isFinite(Number(process.env.DISPATCH_MAX_ATTEMPTS))
    ? Number(process.env.DISPATCH_MAX_ATTEMPTS)
    : 5;

  try {
    const { data: due, error } = await supabase
      .from('crm_message_outbox')
      .select('*')
      .eq('status', 'queued')
      .lte('scheduled_at', nowIso())
      .order('scheduled_at', { ascending: true })
      .limit(limit);

    if (error) return res.status(500).json({ ok: false, error: error.message || 'Query failed' });

    // SMS sending is intentionally disabled for now (Twilio integration will be added later).
    const smsEnabled = process.env.SMS_ENABLED?.toLowerCase() === 'true';

    const sendgridEnabled = process.env.SENDGRID_ENABLED !== 'false';
    const sendgridReady = sendgridEnabled && getSendGridReady();
    const fromEmail = process.env.SENDGRID_FROM_EMAIL || 'noreply@home2smart.com';

    const processed = [];

    for (const msg of due || []) {
      const outbox_id = msg.outbox_id;

      // Move to sending to avoid duplicate runners.
      await markOutbox(supabase, outbox_id, { status: 'sending' });

      try {
        const { data: contact } = await supabase
          .from('crm_contacts')
          .select('*')
          .eq('contact_id', msg.contact_id)
          .single();

        if (!contact) {
          await markOutbox(supabase, outbox_id, {
            status: 'failed',
            attempts: (msg.attempts || 0) + 1,
            last_error: 'Contact not found'
          });
          processed.push({ outbox_id, ok: false, error: 'contact_not_found' });
          continue;
        }

        // Opt-in enforcement
        if (msg.channel === 'sms') {
          if (contact.sms_opt_out || !contact.sms_marketing_opt_in) {
            await markOutbox(supabase, outbox_id, {
              status: 'skipped',
              last_error: contact.sms_opt_out ? 'sms_opt_out=true' : 'sms_marketing_opt_in=false'
            });
            processed.push({ outbox_id, ok: true, skipped: true, reason: 'sms_opt_in' });
            continue;
          }
          if (!msg.to_phone_e164) {
            await markOutbox(supabase, outbox_id, { status: 'failed', last_error: 'Missing to_phone_e164' });
            processed.push({ outbox_id, ok: false, error: 'missing_phone' });
            continue;
          }
        }

        if (msg.channel === 'email') {
          if (contact.email_unsubscribed || !contact.email_marketing_opt_in) {
            await markOutbox(supabase, outbox_id, {
              status: 'skipped',
              last_error: contact.email_unsubscribed ? 'email_unsubscribed=true' : 'email_marketing_opt_in=false'
            });
            processed.push({ outbox_id, ok: true, skipped: true, reason: 'email_opt_in' });
            continue;
          }
          if (!msg.to_email) {
            await markOutbox(supabase, outbox_id, { status: 'failed', last_error: 'Missing to_email' });
            processed.push({ outbox_id, ok: false, error: 'missing_email' });
            continue;
          }
        }

        // Send
        if (msg.channel === 'sms') {
          if (!smsEnabled) {
            await markOutbox(supabase, outbox_id, {
              status: 'skipped',
              last_error: 'sms_disabled'
            });
            processed.push({ outbox_id, ok: true, skipped: true, reason: 'sms_disabled' });
            continue;
          }

          // Placeholder: when Twilio is enabled, implement provider adapter here.
          throw new Error('SMS enabled but no provider configured (Twilio not integrated yet)');
        } else if (msg.channel === 'email') {
          if (!sendgridEnabled) throw new Error('Email disabled (SENDGRID_ENABLED=false)');
          if (!sendgridReady) throw new Error('SendGrid not configured (SENDGRID_API_KEY)');

          const subject = msg.subject || 'Message from Home2Smart';
          const text = msg.text_body || '';
          const html = msg.html_body || undefined;

          const [resp] = await sgMail.send({
            to: msg.to_email,
            from: fromEmail,
            subject,
            text,
            ...(html ? { html } : {})
          });

          const messageId = resp?.headers?.['x-message-id'] || null;

          await markOutbox(supabase, outbox_id, {
            status: 'sent',
            attempts: (msg.attempts || 0) + 1,
            provider: 'sendgrid',
            provider_message_id: messageId
          });

          await supabase.from('crm_message_events').insert({
            outbox_id,
            contact_id: msg.contact_id,
            event_type: 'sent',
            provider: 'sendgrid',
            provider_payload: { message_id: messageId }
          });

          processed.push({ outbox_id, ok: true, provider: 'sendgrid', message_id: messageId });
        } else {
          throw new Error(`Unsupported channel: ${msg.channel}`);
        }

        await audit({
          action: 'dispatch.sent',
          entity_type: 'crm_message_outbox',
          entity_id: outbox_id,
          details: { channel: msg.channel, provider: msg.provider || null },
          ip,
          userAgent
        });

        // Small pacing so we don't spike providers on a single invocation.
        await sleep(50);
      } catch (e) {
        const attempts = (msg.attempts || 0) + 1;
        const terminal = attempts >= maxAttempts;

        await markOutbox(supabase, outbox_id, {
          status: terminal ? 'failed' : 'queued',
          attempts,
          last_error: String(e.message || e)
        });

        processed.push({ outbox_id, ok: false, attempts, error: String(e.message || e), terminal });

        await audit({
          action: 'dispatch.error',
          entity_type: 'crm_message_outbox',
          entity_id: outbox_id,
          details: { error: String(e.message || e), attempts },
          ip,
          userAgent
        });
      }
    }

    return res.status(200).json({ ok: true, processed_count: processed.length, processed });
  } catch (e) {
    console.error('[cron-dispatch] error', e);
    return res.status(500).json({ ok: false, error: e.message || 'Internal error' });
  }
}
