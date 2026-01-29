import twilio from 'twilio';
import { applyCors } from './_lib/cors.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';
import { requireInternalApiKey } from './_lib/auth.js';

function parseUrlEncoded(raw) {
  try {
    const params = new URLSearchParams(String(raw || ''));
    return Object.fromEntries(params.entries());
  } catch {
    return {};
  }
}

async function readRawBody(req, { maxBytes = 1_000_000 } = {}) {
  return await new Promise((resolve) => {
    let total = 0;
    const chunks = [];

    req.on('data', (chunk) => {
      if (!chunk) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        // Stop reading; return what we have.
        try {
          req.removeAllListeners('data');
        } catch {
          // ignore
        }
        resolve(Buffer.concat(chunks).toString('utf8'));
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => resolve(''));
  });
}

async function parseTwilioBody(req) {
  const body = req.body;

  if (body && typeof body === 'object' && !Buffer.isBuffer(body) && !(body instanceof Uint8Array)) {
    return body;
  }

  if (Buffer.isBuffer(body)) return parseUrlEncoded(body.toString('utf8'));
  if (body instanceof Uint8Array) return parseUrlEncoded(Buffer.from(body).toString('utf8'));
  if (typeof body === 'string') return parseUrlEncoded(body);

  // Some runtimes don't populate req.body for x-www-form-urlencoded.
  const raw = await readRawBody(req);
  if (raw) return parseUrlEncoded(raw);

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
  const bodyText = String(props.body || '').trim();
  const candidates = [
    {
      phone: props.phone,
      message: bodyText,
      status: 'inbound',
      error_message: null,
      sent_at: null
    },
    {
      phone: props.phone,
      message_body: bodyText,
      status: 'inbound',
      error_message: null,
      sent_at: null
    },
    // Older schema variants may support provider_message_id, but don't assume it.
    {
      phone: props.phone,
      message: bodyText,
      status: 'inbound',
      provider_message_id: props.sid,
      error_message: null,
      sent_at: null
    },
    // Absolute fallback (may fail if message is required).
    { phone: props.phone, status: 'inbound', message: bodyText }
  ];

  let lastError = null;

  for (const row of candidates) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const { error } = await supabase.from('h2s_sms_log').insert(row);
      if (!error) return { ok: true };
      lastError = error;
    } catch {
      lastError = e;
    }
  }

  if (String(process.env.DEBUG_TWILIO_WEBHOOK || '').toLowerCase() === 'true') {
    console.error('[twilio-webhook] failed to insert inbound h2s_sms_log', {
      phone: props.phone,
      sid: props.sid,
      error: lastError
    });
  }

  let errorText = null;
  try {
    if (lastError && typeof lastError === 'object') {
      errorText =
        String(lastError.message || '') ||
        String(lastError.details || '') ||
        JSON.stringify(lastError);
    } else if (lastError != null) {
      errorText = String(lastError);
    }
  } catch {
    errorText = null;
  }

  return { ok: false, error: errorText };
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
  applyCors(req, res, { methods: 'GET,POST,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();

  if (req.method === 'GET') {
    return res.status(200).json({
      ok: true,
      endpoint: '/api/twilio-webhook',
      accepts: ['POST'],
      note:
        "If Twilio auto-replies with 'Configure your number\'s SMS URL', Twilio is not pointing at this endpoint yet.",
      twilio_console:
        'Configure your Phone Number or Messaging Service Incoming Message webhook to POST to this URL.',
      validate_signature: (process.env.TWILIO_WEBHOOK_VALIDATE || '').toLowerCase() === 'true'
    });
  }

  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  const supabase = getSupabaseServiceClient();

  try {
    const b = await parseTwilioBody(req);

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

    const debug = String(req.query?.debug || '').trim() === '1';

    // Always log inbound (best effort).
    // Prefer raw From if the legacy table stores +E.164; normalizeDigits is used for matching.
    const logPhone = fromE164 || fromDigits || null;
    const insertResult = logPhone
      ? await insertInboundLogBestEffort(supabase, { phone: logPhone, body: bodyRaw, sid })
      : { ok: false };

    if (debug) {
      const auth = requireInternalApiKey(req);
      if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });

      return res.status(200).json({
        ok: true,
        parsed: b,
        fromRaw,
        fromDigits,
        fromE164,
        logPhone,
        sid,
        bodyRaw,
        inserted: insertResult?.ok === true,
        insert_error: insertResult?.ok === true ? null : (insertResult?.error || null)
      });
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
