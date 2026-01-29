import { applyCors } from './_lib/cors.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';
import { requireInternalApiKey } from './_lib/auth.js';

function normalizeDigits(phone) {
  return String(phone || '').replace(/\D/g, '');
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'GET,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();

  const auth = requireInternalApiKey(req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });

  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  const supabase = getSupabaseServiceClient();

  const limit = Math.min(200, Math.max(1, Number(req.query?.limit || 30)));
  const phone = String(req.query?.phone || '').trim();
  const digits = normalizeDigits(phone);

  let q = supabase
    .from('h2s_sms_log')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limit);

  if (digits) {
    const candidates = new Set([digits]);
    if (digits.length === 10) candidates.add(`1${digits}`);
    if (digits.length === 11 && digits.startsWith('1')) candidates.add(digits.slice(1));
    q = q.in('phone', Array.from(candidates));
  }

  const { data, error } = await q;
  if (error) return res.status(500).json({ ok: false, error: String(error.message || error) });

  const rows = Array.isArray(data) ? data : [];

  function pickProviderMessageId(r) {
    const candidates = [
      r?.provider_message_id,
      r?.provider_message_sid,
      r?.message_sid,
      r?.sms_sid,
      r?.sid,
      r?.message_id
    ];
    for (const c of candidates) {
      const v = String(c || '').trim();
      if (v) return v;
    }
    return null;
  }

  function pickBody(r) {
    const candidates = [r?.message_body, r?.message, r?.body, r?.sms_body, r?.text_body];
    for (const c of candidates) {
      const v = String(c || '').trim();
      if (v) return v;
    }
    return '';
  }

  // Internal-only endpoint, but still keep it compact.
  const recent = rows.map((r) => {
    const body = pickBody(r);
    return {
      id: r?.id || null,
      created_at: r?.created_at || null,
      sent_at: r?.sent_at || null,
      phone: r?.phone || null,
      status: r?.status || null,
      provider_message_id: pickProviderMessageId(r),
      has_body: Boolean(body.trim()),
      body_preview: body.trim().slice(0, 120) || null,
      error_message: r?.error_message || r?.last_error || null,
      keys: Object.keys(r || {}).slice(0, 40)
    };
  });

  return res.status(200).json({ ok: true, filter_phone_digits: digits || null, recent });
}
