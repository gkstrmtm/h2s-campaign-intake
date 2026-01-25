import twilio from 'twilio';
import { applyCors } from './_lib/cors.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';

function parseTwilioBody(req) {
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

function normalizeDigits(phone) {
  return String(phone || '').replace(/\D/g, '');
}

function normalizeE164(phone) {
  const s = String(phone || '').trim();
  if (!s) return null;
  if (s.startsWith('+')) return s;
  const digits = normalizeDigits(s);
  if (!digits) return null;
  // Best-effort US default if 10 digits
  if (digits.length === 10) return `+1${digits}`;
  return `+${digits}`;
}

function classifyKeyword(body) {
  const t = String(body || '').trim().toUpperCase();
  if (!t) return null;

  // Twilio standard opt-out keywords
  const stop = new Set(['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT']);
  const start = new Set(['START', 'YES', 'UNSTOP']);

  if (stop.has(t)) return 'opt_out';
  if (start.has(t)) return 'opt_in';
  return null;
}

async function insertInboundLogBestEffort(supabase, props) {
  const candidates = [
    {
      phone: props.phone,
      message_body: props.body,
      status: 'inbound',
      provider_message_id: props.sid,
      error_message: null,
      sent_at: null
    },
    {
      phone: props.phone,
      message: props.body,
      status: 'inbound',
      provider_message_id: props.sid,
      error_message: null,
      sent_at: null
    },
    { phone: props.phone, status: 'inbound' }
  ];

  for (const row of candidates) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const { error } = await supabase.from('h2s_sms_log').insert(row);
      if (!error) return;
    } catch {
      // keep trying
    }
  }
}

function computeRequestUrl(req) {
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  if (!host) return null;
  // req.url includes path + query
  return `${proto}://${host}${req.url}`;
}

export default async function handler(req, res) {
  // Twilio will POST server-to-server; CORS is not required but harmless.
  applyCors(req, res, { methods: 'POST,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  const supabase = getSupabaseServiceClient();

  try {
    const b = parseTwilioBody(req);

    const fromRaw = b.From || b.from || '';
    const bodyRaw = b.Body || b.body || '';
    const sid = String(b.MessageSid || b.SmsSid || b.SID || '').trim() || null;

    const fromDigits = normalizeDigits(fromRaw);
    const fromE164 = normalizeE164(fromRaw);

    // Optional signature validation
    const validate = (process.env.TWILIO_WEBHOOK_VALIDATE || '').toLowerCase() === 'true';
    if (validate) {
      const authToken = process.env.TWILIO_AUTH_TOKEN;
      const signature = req.headers['x-twilio-signature'];
      const url = computeRequestUrl(req);

      if (!authToken || !signature || !url) {
        return res.status(401).json({ ok: false, error: 'Missing webhook validation inputs' });
      }

      const ok = twilio.validateRequest(String(authToken), String(signature), String(url), b);
      if (!ok) {
        return res.status(401).json({ ok: false, error: 'Invalid Twilio signature' });
      }
    }

    // Always log inbound (best effort). Use digits, because legacy tables store normalized digits.
    if (fromDigits) {
      await insertInboundLogBestEffort(supabase, { phone: fromDigits, body: bodyRaw, sid });
    }

    const action = classifyKeyword(bodyRaw);
    if (!action) {
      res.setHeader('Content-Type', 'text/xml');
      return res.status(200).send('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
    }

    const now = new Date().toISOString();

    if (action === 'opt_out') {
      // CRM contacts (E.164)
      if (fromE164) {
        await supabase
          .from('crm_contacts')
          .update({ sms_opt_out: true, sms_opt_out_at: now, updated_at: now })
          .eq('phone_e164', fromE164);
      }

      // Legacy users (digits)
      if (fromDigits) {
        await supabase
          .from('h2s_users')
          .update({ sms_opt_out: true, updated_at: now })
          .eq('phone', fromDigits);
      }
    }

    if (action === 'opt_in') {
      if (fromE164) {
        await supabase
          .from('crm_contacts')
          .update({ sms_opt_out: false, sms_opt_out_at: null, updated_at: now })
          .eq('phone_e164', fromE164);
      }

      if (fromDigits) {
        await supabase
          .from('h2s_users')
          .update({ sms_opt_out: false, updated_at: now })
          .eq('phone', fromDigits);
      }
    }

    res.setHeader('Content-Type', 'text/xml');
    return res.status(200).send('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
  } catch (e) {
    console.error('[twilio-webhook] error', e);
    // Return 200 so Twilio doesn't aggressively retry on transient parse issues.
    res.setHeader('Content-Type', 'text/xml');
    return res.status(200).send('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
  }
}
