import { applyCors } from './_lib/cors.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';
import { requireCrmDevAuth } from './_lib/auth.js';

function normalizeDigits(phone) {
  return String(phone || '').replace(/\D/g, '');
}

function e164CandidatesFromDigits(digitsRaw) {
  const digits = normalizeDigits(digitsRaw);
  if (!digits) return [];
  const out = new Set();

  // Best-effort US default.
  if (digits.length === 10) out.add(`+1${digits}`);
  else if (digits.length === 11 && digits.startsWith('1')) {
    out.add(`+${digits}`);
    out.add(`+1${digits.slice(1)}`);
  } else {
    out.add(`+${digits}`);
  }

  return Array.from(out);
}

function phoneCandidatesForLogLookup(digitsRaw) {
  const digits = normalizeDigits(digitsRaw);
  if (!digits) return [];
  const out = new Set([digits]);

  // Common legacy variants: digits-only, leading 1, and +E.164.
  if (digits.length === 10) {
    out.add(`1${digits}`);
    out.add(`+1${digits}`);
  }

  if (digits.length === 11 && digits.startsWith('1')) {
    out.add(digits.slice(1));
    out.add(`+${digits}`);
    out.add(`+1${digits.slice(1)}`);
  }

  out.add(`+${digits}`);
  return Array.from(out);
}

async function fetchMappedContactsByE164(supabase, e164s) {
  const list = Array.from(new Set((e164s || []).map((x) => String(x || '').trim()).filter(Boolean)));
  if (!list.length) return [];

  const { data } = await supabase
    .from('crm_contacts')
    .select('contact_id, first_name, last_name, email, phone_e164, updated_at')
    .in('phone_e164', list)
    .limit(200);

  return Array.isArray(data) ? data : [];
}

async function fetchSmsLogRowsBestEffort(supabase, { phoneCandidates, limit = 300, ascending = true } = {}) {
  const phones = Array.from(new Set((phoneCandidates || []).map((p) => String(p || '').trim()).filter(Boolean)));
  if (!phones.length) return [];

  const selects = [
    'created_at, sent_at, phone, message_body, message, status, error_message',
    'created_at, phone, message_body, message, status',
    '*'
  ];

  for (const sel of selects) {
    // eslint-disable-next-line no-await-in-loop
    const { data, error } = await supabase
      .from('h2s_sms_log')
      .select(sel)
      .in('phone', phones)
      .order('created_at', { ascending })
      .limit(limit);

    if (error) continue;
    return Array.isArray(data) ? data : [];
  }

  return [];
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'GET,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();

  const auth = requireCrmDevAuth(req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });

  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  const supabase = getSupabaseServiceClient();

  const phone = String(req.query?.phone || '').trim();
  const digits = normalizeDigits(phone);

  // GET /api/unmapped-sms?phone=...
  if (digits) {
    const phoneCandidates = phoneCandidatesForLogLookup(digits);
    const e164Candidates = e164CandidatesFromDigits(digits);

    const mappedContacts = await fetchMappedContactsByE164(supabase, e164Candidates);
    const mapped = mappedContacts[0] || null;

    const logRows = await fetchSmsLogRowsBestEffort(supabase, {
      phoneCandidates,
      limit: 300,
      ascending: true
    });

    const logMsgs = (Array.isArray(logRows) ? logRows : []).map((r) => {
      const created_at = r?.sent_at || r?.created_at || null;
      const text_body = String(r?.message_body || r?.message || '').trim() || '(No body)';
      const status = String(r?.status || '').trim() || null;
      return {
        channel: 'sms',
        direction: status === 'inbound' ? 'in' : 'out',
        status: status,
        created_at,
        scheduled_at: created_at,
        text_body,
        provider: 'twilio',
        provider_message_id: r?.provider_message_id || r?.provider_message_sid || r?.message_sid || r?.sms_sid || r?.sid || null,
        outbox_id: null,
        to_phone_e164: null,
        to_email: null,
        subject: null,
        html_body: null,
        attempts: null,
        last_error: r?.error_message || null
      };
    });

    const { data: outboxRows } = await supabase
      .from('crm_message_outbox')
      .select('outbox_id, created_at, scheduled_at, status, provider, provider_message_id, to_phone_e164, text_body, attempts, last_error')
      .eq('channel', 'sms')
      .in('to_phone_e164', e164Candidates)
      .order('created_at', { ascending: true })
      .limit(200);

    const outboundMsgs = (Array.isArray(outboxRows) ? outboxRows : []).map((m) => ({
      channel: 'sms',
      direction: 'out',
      status: m?.status || null,
      created_at: m?.created_at || null,
      scheduled_at: m?.scheduled_at || null,
      text_body: m?.text_body || null,
      provider: m?.provider || null,
      provider_message_id: m?.provider_message_id || null,
      outbox_id: m?.outbox_id || null,
      to_phone_e164: m?.to_phone_e164 || null,
      to_email: null,
      subject: null,
      html_body: null,
      attempts: m?.attempts ?? null,
      last_error: m?.last_error || null
    }));

    const outboxProviderIds = new Set(
      outboundMsgs.map((m) => String(m?.provider_message_id || '').trim()).filter(Boolean)
    );
    const dedupedLog = logMsgs.filter((m) => {
      const id = String(m?.provider_message_id || '').trim();
      return !id || !outboxProviderIds.has(id);
    });

    const messages = dedupedLog.concat(outboundMsgs).filter((m) => m && m.created_at);
    messages.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));

    return res.status(200).json({
      ok: true,
      phone_digits: digits,
      phone_e164_candidates: e164Candidates,
      mapped_contact: mapped,
      messages
    });
  }

  // GET /api/unmapped-sms  (list)
  const limit = Math.min(300, Math.max(25, Number(req.query?.limit || 200)));
  const listSelects = [
    'created_at, sent_at, phone, message_body, message, status',
    'created_at, sent_at, phone, message, status',
    '*'
  ];

  let inbound = [];
  for (const sel of listSelects) {
    // eslint-disable-next-line no-await-in-loop
    const { data, error } = await supabase
      .from('h2s_sms_log')
      .select(sel)
      .eq('status', 'inbound')
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) continue;
    inbound = Array.isArray(data) ? data : [];
    break;
  }

  // Group by phone digits (as stored in legacy log)
  const byPhone = new Map();
  for (const r of inbound) {
    const p = normalizeDigits(r?.phone);
    if (!p) continue;
    if (!byPhone.has(p)) {
      const text = String(r?.message_body || r?.message || '').trim() || '(No body)';
      byPhone.set(p, {
        phone_digits: p,
        last_received_at: r?.sent_at || r?.created_at || null,
        last_text: text,
        inbound_count: 1
      });
    } else {
      const cur = byPhone.get(p);
      cur.inbound_count += 1;
    }
  }

  const items = Array.from(byPhone.values());
  const allE164s = items.flatMap((it) => e164CandidatesFromDigits(it.phone_digits));
  const mappedContacts = await fetchMappedContactsByE164(supabase, allE164s);
  const mappedByE164 = new Map(mappedContacts.map((c) => [String(c.phone_e164 || ''), c]));

  const unmapped = items
    .map((it) => {
      const e164Candidates = e164CandidatesFromDigits(it.phone_digits);
      const mapped = e164Candidates.map((e) => mappedByE164.get(e)).find(Boolean) || null;
      return {
        ...it,
        phone_e164: e164Candidates[0] || null,
        mapped_contact: mapped
      };
    })
    .filter((it) => !it.mapped_contact)
    .sort((a, b) => String(b.last_received_at || '').localeCompare(String(a.last_received_at || '')));

  return res.status(200).json({ ok: true, threads: unmapped });
}
