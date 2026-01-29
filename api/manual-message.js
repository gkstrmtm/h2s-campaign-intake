import sgMail from '@sendgrid/mail';
import twilio from 'twilio';
import { applyCors } from './_lib/cors.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';
import { requireCrmDevAuth } from './_lib/auth.js';
import { getClientIp } from './_lib/request.js';
import { audit, nowIso, renderVars } from './_lib/crm.js';
import { isTwilioEnabled } from './_lib/flags.js';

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

function channelFrom(input) {
  const c = String(input || '').trim().toLowerCase();
  if (c === 'sms' || c === 'email') return c;
  return null;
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

  const body = req.body || {};
  const contact_id = String(body.contact_id || '').trim();
  const channel = channelFrom(body.channel);
  const subjectRaw = body.subject == null ? '' : String(body.subject);
  const textBodyRaw = body.text_body == null ? '' : String(body.text_body);
  const htmlBodyRaw = body.html_body == null ? '' : String(body.html_body);

  if (!contact_id) return res.status(400).json({ ok: false, error: 'Missing contact_id' });
  if (!channel) return res.status(400).json({ ok: false, error: 'Missing/invalid channel (sms|email)' });

  let subject = subjectRaw.trim().slice(0, 500) || null;
  let text_body = textBodyRaw.trim() || null;
  let html_body = htmlBodyRaw.trim() || null;

  if (channel === 'sms') {
    if (!text_body) return res.status(400).json({ ok: false, error: 'SMS requires text_body' });
    if (text_body.length > 2400) return res.status(400).json({ ok: false, error: 'SMS too long' });
  }

  if (channel === 'email') {
    if (!subject) return res.status(400).json({ ok: false, error: 'Email requires subject' });
    if (!text_body && !html_body) return res.status(400).json({ ok: false, error: 'Email requires text_body or html_body' });
  }

  const { data: contact, error: cErr } = await supabase
    .from('crm_contacts')
    .select('*')
    .eq('contact_id', contact_id)
    .single();

  if (cErr || !contact) return res.status(404).json({ ok: false, error: 'Contact not found' });

  // Render variables for one-off/manual messages.
  // Tokens are in the form {first_name}, {name}, etc.
  try {
    const first = String(contact.first_name || '').trim();
    const last = String(contact.last_name || '').trim();
    const full = String(contact.full_name || '').trim() || [first, last].filter(Boolean).join(' ').trim();
    const name = String(contact.name || '').trim() || full || first || last || '';
    const baseUrl = (
      process.env.PUBLIC_BASE_URL ||
      (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : '')
    );
    const attrs = contact.attributes && typeof contact.attributes === 'object' ? contact.attributes : {};
    const custom = attrs.custom_vars && typeof attrs.custom_vars === 'object' ? attrs.custom_vars : {};
    const vars = Object.assign({}, custom, {
      name,
      first_name: first,
      last_name: last,
      full_name: full,
      email: String(contact.email || '').trim(),
      phone: String(contact.phone_e164 || '').trim(),
      base_url: String(baseUrl || '').replace(/\/$/, '')
    });

    if (channel === 'email' && subject) subject = renderVars(subject, vars).trim().slice(0, 500) || null;
    if (text_body) text_body = renderVars(text_body, vars).trim() || null;
    if (channel === 'email' && html_body) html_body = renderVars(html_body, vars).trim() || null;
  } catch {
    // Non-blocking.
  }

  if (channel === 'sms') {
    if (contact.sms_opt_out) return res.status(400).json({ ok: false, error: 'Contact is opted out of SMS' });
    if (!String(contact.phone_e164 || '').trim()) return res.status(400).json({ ok: false, error: 'Contact missing phone' });
  }

  if (channel === 'email') {
    if (contact.email_unsubscribed) return res.status(400).json({ ok: false, error: 'Contact is unsubscribed from email' });
    if (!String(contact.email || '').trim()) return res.status(400).json({ ok: false, error: 'Contact missing email' });
  }

  const scheduled_at = nowIso();

  const outboxInsert = {
    contact_id,
    campaign_id: null,
    campaign_step_id: null,
    enrollment_id: null,

    channel,

    to_phone_e164: channel === 'sms' ? String(contact.phone_e164 || '').trim() : null,
    to_email: channel === 'email' ? String(contact.email || '').trim() : null,

    subject: channel === 'email' ? subject : null,
    text_body,
    html_body: channel === 'email' ? html_body : null,

    scheduled_at,
    status: 'sending',
    attempts: 0,
    last_error: null,

    provider: null,
    provider_message_id: null,

    idempotency_key: null
  };

  const { data: outboxRow, error: oErr } = await supabase
    .from('crm_message_outbox')
    .insert(outboxInsert)
    .select('*')
    .single();

  if (oErr || !outboxRow) return res.status(500).json({ ok: false, error: oErr?.message || 'Failed to create outbox message' });

  const outbox_id = String(outboxRow.outbox_id);

  try {
    if (channel === 'sms') {
      const tw = getTwilioReady();
      if (!tw.ok) {
        const reqd = tw.required || null;
        throw new Error(reqd ? `${tw.reason} (${reqd.join(', ')})` : String(tw.reason || 'twilio_not_configured'));
      }

      const smsPayload = {
        to: String(outboxRow.to_phone_e164 || '').trim(),
        body: String(text_body || '').trim() || 'Message from Home2Smart'
      };

      if (tw.messagingServiceSid) smsPayload.messagingServiceSid = tw.messagingServiceSid;
      else smsPayload.from = tw.fromPhone;
      if (tw.statusCallback) smsPayload.statusCallback = tw.statusCallback;

      const smsResult = await tw.client.messages.create(smsPayload);

      await supabase
        .from('crm_message_outbox')
        .update({
          status: 'sent',
          attempts: 1,
          last_error: null,
          provider: 'twilio',
          provider_message_id: smsResult.sid,
          updated_at: nowIso()
        })
        .eq('outbox_id', outbox_id);

      await supabase.from('crm_message_events').insert({
        outbox_id,
        contact_id,
        event_type: 'sent',
        provider: 'twilio',
        provider_payload: { sid: smsResult.sid, status: smsResult.status }
      });

      await audit({
        action: 'manual_message.send',
        entity_type: 'crm_message_outbox',
        entity_id: outbox_id,
        details: { channel: 'sms', to: outboxRow.to_phone_e164 },
        ip,
        userAgent,
        actor_type: auth.mode === 'internal' ? 'api_key' : 'system',
        actor_id: auth.mode || 'api'
      });

      return res.status(200).json({ ok: true, outbox_id, channel: 'sms', provider: 'twilio', sid: smsResult.sid, status: smsResult.status });
    }

    if (channel === 'email') {
      const enabled = process.env.SENDGRID_ENABLED !== 'false';
      if (!enabled) throw new Error('Email disabled (SENDGRID_ENABLED=false)');
      const ready = getSendGridReady();
      if (!ready) throw new Error('SendGrid not configured (SENDGRID_API_KEY)');

      const fromEmail = process.env.SENDGRID_FROM_EMAIL || 'noreply@home2smart.com';
      const replyToEmail = process.env.SENDGRID_REPLY_TO_EMAIL || fromEmail;

      const [resp] = await sgMail.send({
        to: outboxRow.to_email,
        from: fromEmail,
        replyTo: replyToEmail,
        subject: subject || 'Message from Home2Smart',
        text: text_body || '',
        ...(html_body ? { html: html_body } : {})
      });

      const messageId = resp?.headers?.['x-message-id'] || null;

      await supabase
        .from('crm_message_outbox')
        .update({
          status: 'sent',
          attempts: 1,
          last_error: null,
          provider: 'sendgrid',
          provider_message_id: messageId,
          updated_at: nowIso()
        })
        .eq('outbox_id', outbox_id);

      await supabase.from('crm_message_events').insert({
        outbox_id,
        contact_id,
        event_type: 'sent',
        provider: 'sendgrid',
        provider_payload: { message_id: messageId }
      });

      await audit({
        action: 'manual_message.send',
        entity_type: 'crm_message_outbox',
        entity_id: outbox_id,
        details: { channel: 'email', to: outboxRow.to_email },
        ip,
        userAgent,
        actor_type: auth.mode === 'internal' ? 'api_key' : 'system',
        actor_id: auth.mode || 'api'
      });

      return res.status(200).json({ ok: true, outbox_id, channel: 'email', provider: 'sendgrid', message_id: messageId });
    }

    return res.status(400).json({ ok: false, error: 'Unsupported channel' });
  } catch (e) {
    const msg = String(e?.message || e || 'Send failed');

    await supabase
      .from('crm_message_outbox')
      .update({
        status: 'failed',
        attempts: 1,
        last_error: msg,
        updated_at: nowIso()
      })
      .eq('outbox_id', outbox_id);

    await supabase.from('crm_message_events').insert({
      outbox_id,
      contact_id,
      event_type: 'failed',
      provider: null,
      provider_payload: { error: msg }
    });

    return res.status(500).json({ ok: false, error: msg, outbox_id });
  }
}
