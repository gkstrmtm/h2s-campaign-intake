import Busboy from 'busboy';
import crypto from 'crypto';
import { applyCors } from './_lib/cors.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';

export const config = {
  api: {
    bodyParser: false
  }
};

function safeText(v, max = 20000) {
  const s = v == null ? '' : String(v);
  return s.length > max ? s.slice(0, max) : s;
}

function extractEmail(input) {
  const s = String(input || '').trim();
  if (!s) return null;
  const m = s.match(/<([^>]+@[^>]+)>/);
  if (m && m[1]) return m[1].trim().toLowerCase();
  const m2 = s.match(/([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/i);
  if (m2 && m2[1]) return m2[1].trim().toLowerCase();
  return null;
}

async function readRawBody(req, limitBytes = 2 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > limitBytes) throw new Error('Payload too large');
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function parseBody(req) {
  const ct = String(req.headers['content-type'] || '').toLowerCase();

  if (ct.includes('multipart/form-data')) {
    return await new Promise((resolve, reject) => {
      const bb = Busboy({ headers: req.headers, limits: { fields: 80, fieldSize: 512 * 1024, files: 0 } });
      const fields = {};

      bb.on('field', (name, val) => {
        fields[String(name)] = val;
      });
      bb.on('file', (_name, stream) => {
        stream.resume();
      });
      bb.on('error', reject);
      bb.on('finish', () => resolve(fields));

      req.pipe(bb);
    });
  }

  if (req.body && typeof req.body === 'object') return req.body;

  let raw = null;
  if (typeof req.body === 'string') raw = Buffer.from(req.body);
  else raw = await readRawBody(req);

  const text = raw.toString('utf-8');

  if (ct.includes('application/json')) {
    try {
      return JSON.parse(text || '{}');
    } catch {
      return {};
    }
  }

  try {
    const params = new URLSearchParams(text);
    return Object.fromEntries(params.entries());
  } catch {
    return {};
  }
}

function computeIdempotencyKey(parts) {
  const base = [
    safeText(parts?.provider_message_id || '', 500),
    safeText(parts?.from_email || '', 500),
    safeText(parts?.to_email || '', 500),
    safeText(parts?.subject || '', 500),
    safeText(parts?.date || '', 500)
  ]
    .filter(Boolean)
    .join('|') || JSON.stringify(parts || {});

  return crypto.createHash('sha256').update(base).digest('hex');
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'POST,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  const expectedToken = String(process.env.INBOUND_EMAIL_TOKEN || '').trim();
  if (expectedToken) {
    const got = String(req.headers['x-inbound-token'] || req.query?.token || '').trim();
    if (!got || got !== expectedToken) return res.status(401).json({ ok: false, error: 'Unauthorized' });
  }

  const supabase = getSupabaseServiceClient();

  try {
    const b = await parseBody(req);

    const fromRaw = b.from || b.From || '';
    const toRaw = b.to || b.To || '';
    const subjectRaw = b.subject || b.Subject || '';
    const textRaw = b.text || b.Text || b['text/plain'] || '';
    const htmlRaw = b.html || b.Html || b['text/html'] || '';
    const headersRaw = b.headers || b.Headers || '';
    const envelopeRaw = b.envelope || b.Envelope || '';

    const from_email = extractEmail(fromRaw);
    const to_email = extractEmail(toRaw) || safeText(toRaw, 500).trim().toLowerCase() || null;
    const subject = safeText(subjectRaw, 500).trim() || null;
    const text_body = safeText(textRaw, 20000).trim() || null;
    const html_body = safeText(htmlRaw, 50000).trim() || null;

    let provider_message_id = null;
    try {
      const headersStr = typeof headersRaw === 'string' ? headersRaw : JSON.stringify(headersRaw);
      const m = String(headersStr || '').match(/message-id:\s*<?([^>\n\r]+)>?/i);
      if (m && m[1]) provider_message_id = String(m[1]).trim();
    } catch {
      provider_message_id = null;
    }

    const now = new Date().toISOString();

    let contact_id = null;
    if (from_email) {
      const { data: contact } = await supabase
        .from('crm_contacts')
        .select('contact_id')
        .ilike('email', from_email)
        .limit(1)
        .maybeSingle();
      if (contact?.contact_id) contact_id = contact.contact_id;
    }

    const payload = {
      channel: 'email',
      direction: 'in',
      from_email,
      to_email,
      subject,
      text_body,
      html_body,
      provider: 'sendgrid',
      provider_message_id,
      headers: safeText(headersRaw, 20000),
      envelope: safeText(envelopeRaw, 20000)
    };

    const idempotency_key = computeIdempotencyKey({
      provider_message_id,
      from_email,
      to_email,
      subject,
      date: b.date || b.Date || ''
    });

    const { error } = await supabase.from('crm_events').insert({
      contact_id,
      event_type: 'message_inbound',
      source: 'sendgrid_inbound',
      occurred_at: now,
      idempotency_key,
      payload
    });

    if (error) {
      const msg = String(error.message || '');
      if (!/duplicate key/i.test(msg)) {
        console.error('[inbound-email] insert error', error);
      }
    }

    return res.status(200).json({ ok: true });
  } catch (e) {
    console.error('[inbound-email] error', e);
    return res.status(200).json({ ok: true });
  }
}
