import sgMail from '@sendgrid/mail';
import twilio from 'twilio';
import { applyCors } from './_lib/cors.js';
import { getClientIp } from './_lib/request.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';
import { requireCrmDevAuth } from './_lib/auth.js';
import { audit, nowIso } from './_lib/crm.js';
import { isTwilioEnabled } from './_lib/flags.js';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function isTerminalConfigError(message) {
  const m = String(message || '').toLowerCase();
  if (!m) return false;

  // Provider/config problems that won't fix themselves by retrying.
  if (m.includes('sendgrid not configured')) return true;
  if (m.includes('email disabled')) return true;
  if (m.includes('missing twilio env vars')) return true;
  if (m.includes('use_twilio!=true')) return true;
  if (m.includes('twilio_disabled')) return true;
  if (m.includes('sms_enabled!=true')) return true;
  if (m.includes("mismatch between the 'from' number")) return true;
  if (m.includes('from number') && m.includes('account') && m.includes('mismatch')) return true;
  if (m.includes('not a valid, sms-capable') && m.includes('for your account')) return true;

  return false;
}

function getSendGridReady() {
  const apiKey = process.env.SENDGRID_API_KEY;
  if (!apiKey) return false;
  sgMail.setApiKey(apiKey);
  return true;
}

function getTwilioReady() {
  const useTwilio = isTwilioEnabled(process.env);
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  const fromPhone = process.env.TWILIO_PHONE_NUMBER || process.env.TWILIO_FROM_NUMBER;
  const messagingServiceSid = process.env.TWILIO_MESSAGING_SERVICE_SID;
  const baseUrl =
    process.env.PUBLIC_BASE_URL ||
    (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : null);
  const statusCallback = baseUrl ? `${String(baseUrl).replace(/\/$/, '')}/api/twilio-status` : null;
  if (!useTwilio) return { ok: false, reason: 'TWILIO_DISABLED' };
  if (!accountSid || !authToken || (!fromPhone && !messagingServiceSid)) {
    return {
      ok: false,
      reason: 'Missing Twilio env vars',
      required: ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_PHONE_NUMBER or TWILIO_MESSAGING_SERVICE_SID']
    };
  }
  return {
    ok: true,
    client: twilio(accountSid, authToken),
    fromPhone,
    messagingServiceSid,
    statusCallback
  };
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
  const windowSeconds = Math.min(300, Math.max(0, Number(req.body?.window_seconds || 0)));

  // Basic retry policy
  const maxAttempts = Number.isFinite(Number(process.env.DISPATCH_MAX_ATTEMPTS))
    ? Number(process.env.DISPATCH_MAX_ATTEMPTS)
    : 5;

  try {
    const now = Date.now();
    const dueCutoff = new Date(now + windowSeconds * 1000).toISOString();

    const { data: due, error } = await supabase
      .from('crm_message_outbox')
      .select('*')
      .eq('status', 'queued')
      .lte('scheduled_at', dueCutoff)
      .order('scheduled_at', { ascending: true })
      .limit(limit);

    if (error) return res.status(500).json({ ok: false, error: error.message || 'Query failed' });

    const smsEnabled = isTwilioEnabled(process.env);
    const twilio = smsEnabled ? getTwilioReady() : { ok: false, reason: 'TWILIO_DISABLED' };

    const sendgridEnabled = process.env.SENDGRID_ENABLED !== 'false';
    const sendgridReady = sendgridEnabled && getSendGridReady();
    const fromEmail = process.env.SENDGRID_FROM_EMAIL || 'noreply@home2smart.com';
    const replyToEmail = process.env.SENDGRID_REPLY_TO_EMAIL || fromEmail;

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
          const fallbackPhone = contact.phone_e164 ? String(contact.phone_e164).trim() : '';
          const currentPhone = msg.to_phone_e164 ? String(msg.to_phone_e164).trim() : '';
          const toPhone = currentPhone || fallbackPhone;
          if (toPhone && toPhone !== currentPhone) {
            await markOutbox(supabase, outbox_id, { to_phone_e164: toPhone });
            msg.to_phone_e164 = toPhone;
          }
          if (!String(msg.to_phone_e164 || '').trim()) {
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
          const fallbackEmail = contact.email ? String(contact.email).trim() : '';
          const currentEmail = msg.to_email ? String(msg.to_email).trim() : '';
          const toEmail = currentEmail || fallbackEmail;
          if (toEmail && toEmail !== currentEmail) {
            await markOutbox(supabase, outbox_id, { to_email: toEmail });
            msg.to_email = toEmail;
          }
          if (!String(msg.to_email || '').trim()) {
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

          if (!twilio.ok) {
            const reason = twilio.reason || 'twilio_not_configured';
            const reqd = twilio.required || null;
            throw new Error(reqd ? `${reason} (${reqd.join(', ')})` : reason);
          }

          const text = msg.text_body || '';
          const body = text || 'Message from Home2Smart';

          const smsPayload = {
            to: String(msg.to_phone_e164 || '').trim(),
            body
          };

          if (twilio.messagingServiceSid) smsPayload.messagingServiceSid = twilio.messagingServiceSid;
          else smsPayload.from = twilio.fromPhone;
          if (twilio.statusCallback) smsPayload.statusCallback = twilio.statusCallback;

          const smsResult = await twilio.client.messages.create(smsPayload);

          await markOutbox(supabase, outbox_id, {
            status: 'sent',
            attempts: (msg.attempts || 0) + 1,
            provider: 'twilio',
            provider_message_id: smsResult.sid
          });

          await supabase.from('crm_message_events').insert({
            outbox_id,
            contact_id: msg.contact_id,
            event_type: 'sent',
            provider: 'twilio',
            provider_payload: { sid: smsResult.sid, status: smsResult.status }
          });

          processed.push({ outbox_id, ok: true, provider: 'twilio', sid: smsResult.sid, status: smsResult.status });
        } else if (msg.channel === 'email') {
          if (!sendgridEnabled) throw new Error('Email disabled (SENDGRID_ENABLED=false)');
          if (!sendgridReady) throw new Error('SendGrid not configured (SENDGRID_API_KEY)');

          const subject = msg.subject || 'Message from Home2Smart';
          const text = msg.text_body || '';
          const html = msg.html_body || undefined;

          const [resp] = await sgMail.send({
            to: msg.to_email,
            from: fromEmail,
            replyTo: replyToEmail,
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
        const errMsg = String(e.message || e);
        const terminal = attempts >= maxAttempts || isTerminalConfigError(errMsg);

        await markOutbox(supabase, outbox_id, {
          status: terminal ? 'failed' : 'queued',
          attempts,
          last_error: errMsg
        });

        processed.push({ outbox_id, ok: false, attempts, error: errMsg, terminal });

        await audit({
          action: 'dispatch.error',
          entity_type: 'crm_message_outbox',
          entity_id: outbox_id,
          details: { error: errMsg, attempts },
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
