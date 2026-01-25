import { applyCors } from './_lib/cors.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';
import { getClientIp } from './_lib/request.js';
import { audit, nowIso } from './_lib/crm.js';

function normalizeTwilioStatus(status) {
  const s = String(status || '').toLowerCase().trim();
  if (!s) return null;
  // Twilio statuses: queued, sending, sent, delivered, undelivered, failed
  if (s === 'delivered') return 'delivered';
  if (s === 'failed' || s === 'undelivered') return 'failed';
  if (s === 'sent') return 'sent';
  // For intermediate states, treat as 'sent' event (accepted by provider) but don't override outbox status if already 'sent'.
  if (s === 'queued' || s === 'sending' || s === 'accepted') return 'sent';
  return null;
}

function parseTwilioBody(req) {
  // In Vercel, req.body may be an object. In local-dev, non-JSON bodies come through as raw string.
  const body = req.body;
  if (!body) return {};
  if (typeof body === 'object') return body;
  if (typeof body === 'string') {
    try {
      const params = new URLSearchParams(body);
      return Object.fromEntries(params.entries());
    } catch {
      return {};
    }
  }
  return {};
}

export default async function handler(req, res) {
  // Twilio will POST server-to-server; CORS is not required but harmless.
  applyCors(req, res, { methods: 'POST,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  const supabase = getSupabaseServiceClient();
  const ip = getClientIp(req);
  const userAgent = req.headers['user-agent'] || null;

  try {
    const b = parseTwilioBody(req);

    const provider_message_id = String(b.MessageSid || b.SmsSid || b.SID || '').trim();
    const statusRaw = b.MessageStatus || b.SmsStatus || b.Status;
    const event_type = normalizeTwilioStatus(statusRaw);

    if (!provider_message_id) {
      return res.status(400).json({ ok: false, error: 'Missing MessageSid' });
    }

    const { data: msg } = await supabase
      .from('crm_message_outbox')
      .select('*')
      .eq('provider_message_id', provider_message_id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!msg) {
      // Twilio sometimes callbacks for messages we didn't originate (or before we persist); ack anyway.
      return res.status(200).json({ ok: true, ignored: true });
    }

    // Always record the callback payload (trimmed), even if we don't recognize the status.
    const provider_payload = {
      status: statusRaw != null ? String(statusRaw) : null,
      error_code: b.ErrorCode != null ? String(b.ErrorCode) : null,
      error_message: b.ErrorMessage != null ? String(b.ErrorMessage) : null,
      to: b.To != null ? String(b.To) : null,
      from: b.From != null ? String(b.From) : null
    };

    await supabase.from('crm_message_events').insert({
      outbox_id: msg.outbox_id,
      contact_id: msg.contact_id,
      event_type: event_type || 'sent',
      provider: 'twilio',
      provider_payload
    });

    // Update outbox status for terminal outcomes.
    const patch = { updated_at: nowIso() };

    if (event_type === 'delivered') {
      patch.status = 'delivered';
    }

    if (event_type === 'failed') {
      patch.status = 'failed';
      const parts = [];
      if (provider_payload.error_code) parts.push(provider_payload.error_code);
      if (provider_payload.error_message) parts.push(provider_payload.error_message);
      if (parts.length) patch.last_error = `twilio:${parts.join(' ')}`;
    }

    await supabase
      .from('crm_message_outbox')
      .update(patch)
      .eq('outbox_id', msg.outbox_id);

    await audit({
      action: 'twilio.status_callback',
      entity_type: 'crm_message_outbox',
      entity_id: msg.outbox_id,
      details: { provider_message_id, status: String(statusRaw || '') },
      ip,
      userAgent
    });

    return res.status(200).json({ ok: true });
  } catch (e) {
    console.error('[twilio-status] error', e);
    // Return 200 so Twilio doesn't aggressively retry on transient parse issues.
    return res.status(200).json({ ok: false, error: e?.message || 'Internal error' });
  }
}
