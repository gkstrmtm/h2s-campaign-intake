import { applyCors } from './_lib/cors.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';
import { getClientIp } from './_lib/request.js';
import { requireCrmDevAuth } from './_lib/auth.js';
import { upsertContact, audit } from './_lib/crm.js';

function normalizeDigits(phone) {
  return String(phone || '').replace(/\D/g, '');
}

async function fetchSmsLogBestEffort(supabase, contact) {
  const e164 = String(contact?.phone_e164 || '').trim();
  if (!e164) return [];

  const digits = normalizeDigits(e164);
  if (!digits) return [];

  const candidates = new Set([digits, e164]);
  candidates.add(`+${digits}`);
  if (digits.length === 10) {
    candidates.add(`1${digits}`);
    candidates.add(`+1${digits}`);
  }
  if (digits.length === 11 && digits.startsWith('1')) {
    candidates.add(digits.slice(1));
    candidates.add(`+${digits}`);
    candidates.add(`+1${digits.slice(1)}`);
  }

  const selects = [
    'created_at, sent_at, phone, message_body, message, status, provider_message_id, error_message',
    'created_at, phone, message_body, message, status, provider_message_id',
    '*'
  ];

  for (const sel of selects) {
    // eslint-disable-next-line no-await-in-loop
    const { data, error } = await supabase
      .from('h2s_sms_log')
      .select(sel)
      .in('phone', Array.from(candidates))
      .order('created_at', { ascending: false })
      .limit(200);

    if (error) continue;

    const rows = Array.isArray(data) ? data : [];
    return rows.map((r) => {
      const created_at = r?.sent_at || r?.created_at || null;
      const text_body = String(r?.message_body || r?.message || '').trim() || '(No body)';
      const status = String(r?.status || '').trim() || null;
      return {
        channel: 'sms',
        direction: status === 'inbound' ? 'in' : 'out',
        status,
        created_at,
        scheduled_at: created_at,
        text_body,
        provider: 'twilio',
        provider_message_id: r?.provider_message_id || null,
        outbox_id: null,
        to_phone_e164: null,
        to_email: null,
        subject: null,
        html_body: null,
        attempts: null,
        last_error: r?.error_message || null
      };
    });
  }

  return [];
}

async function fetchInboundEmailBestEffort(supabase, contact_id) {
  const id = String(contact_id || '').trim();
  if (!id) return [];

  // Stored as crm_events so we don't need a new table.
  // payload: { channel:'email', direction:'in', from_email, to_email, subject, text_body, html_body, provider, provider_message_id }
  const { data } = await supabase
    .from('crm_events')
    .select('occurred_at,payload')
    .eq('contact_id', id)
    .eq('event_type', 'message_inbound')
    .eq('payload->>channel', 'email')
    .order('occurred_at', { ascending: false })
    .limit(100);

  const rows = Array.isArray(data) ? data : [];
  return rows
    .map((r) => {
      const p = r?.payload && typeof r.payload === 'object' ? r.payload : {};
      return {
        channel: 'email',
        direction: 'in',
        created_at: r?.occurred_at || null,
        status: 'received',
        provider: p.provider || 'sendgrid',
        provider_message_id: p.provider_message_id || null,
        subject: p.subject || null,
        text_body: p.text_body || null,
        html_body: p.html_body || null,
        from_email: p.from_email || null,
        to_email: p.to_email || null
      };
    })
    .filter((m) => m.created_at);
}

function parseMoneyToCents(value) {
  if (value == null) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value * 100);
  const raw = String(value).trim();
  if (!raw) return null;
  const cleaned = raw.replace(/[^0-9.\-]/g, '');
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}

function getAttributeNumber(attrs, keys) {
  if (!attrs || typeof attrs !== 'object') return null;
  for (const k of keys) {
    if (!(k in attrs)) continue;
    const v = attrs[k];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    const n = Number(String(v).trim());
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function extractInterestItemsFromEvent(evt) {
  const payload = evt?.payload && typeof evt.payload === 'object' ? evt.payload : {};
  const occurred_at = evt?.occurred_at || null;
  const type = String(evt?.event_type || '').trim();

  const out = [];

  if (type === 'lead_captured') {
    const intents = Array.isArray(payload.intents) ? payload.intents : (payload.intent ? [payload.intent] : []);
    for (const i of intents) {
      const label = String(i || '').trim();
      if (!label) continue;
      out.push({ kind: 'interest', label, source: 'lead_captured', occurred_at });
    }
  }

  if (type === 'quote_created') {
    const pkg = String(payload.package_type || '').trim();
    if (pkg) out.push({ kind: 'interest', label: `Quote: ${pkg}`, source: 'quote_created', occurred_at });
  }

  return out;
}

function extractPurchaseItemsFromEvent(evt) {
  const payload = evt?.payload && typeof evt.payload === 'object' ? evt.payload : {};
  const occurred_at = evt?.occurred_at || null;
  const out = [];

  // Common shapes:
  // - { items: [{ name, title, sku, quantity, price, price_cents }] }
  // - { product, service, plan }
  // - { amount, total, amount_cents, total_cents }
  const items = Array.isArray(payload.items) ? payload.items : [];
  for (const it of items) {
    const name = String(it?.name || it?.title || it?.sku || 'Item').trim();
    const qty = (typeof it?.quantity === 'number' && Number.isFinite(it.quantity) ? Math.max(1, Math.round(it.quantity)) : 1);
    const cents =
      (typeof it?.price_cents === 'number' && Number.isFinite(it.price_cents) ? Math.round(it.price_cents) : null) ??
      (typeof it?.amount_cents === 'number' && Number.isFinite(it.amount_cents) ? Math.round(it.amount_cents) : null) ??
      (typeof it?.total_cents === 'number' && Number.isFinite(it.total_cents) ? Math.round(it.total_cents) : null);
    const dollars = cents == null ? (parseMoneyToCents(it?.price) ?? parseMoneyToCents(it?.amount) ?? parseMoneyToCents(it?.total)) : null;
    const perItemCents = cents != null ? Math.max(0, cents) : (dollars != null ? Math.max(0, dollars) : null);
    out.push({ kind: 'purchase', label: name, quantity: qty, amount_cents: perItemCents, source: 'purchase_completed', occurred_at });
  }

  if (!out.length) {
    const label = String(payload.product || payload.service || payload.plan || '').trim() || 'Purchase';
    const cents =
      (typeof payload.amount_cents === 'number' && Number.isFinite(payload.amount_cents) ? Math.round(payload.amount_cents) : null) ??
      (typeof payload.total_cents === 'number' && Number.isFinite(payload.total_cents) ? Math.round(payload.total_cents) : null) ??
      (typeof payload.order_total_cents === 'number' && Number.isFinite(payload.order_total_cents) ? Math.round(payload.order_total_cents) : null);
    const dollars = cents == null
      ? (parseMoneyToCents(payload.amount) ?? parseMoneyToCents(payload.total) ?? parseMoneyToCents(payload.order_total) ?? parseMoneyToCents(payload.price))
      : null;
    const amount_cents = cents != null ? Math.max(0, cents) : (dollars != null ? Math.max(0, dollars) : null);
    out.push({ kind: 'purchase', label, quantity: 1, amount_cents, source: 'purchase_completed', occurred_at });
  }

  return out;
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'GET,POST,PATCH,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();

  const auth = requireCrmDevAuth(req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });

  const supabase = getSupabaseServiceClient();
  const ip = getClientIp(req);
  const userAgent = req.headers['user-agent'] || null;

  // GET /api/contacts?contact_id=...
  if (req.method === 'GET') {
    const contact_id = String(req.query?.contact_id || '').trim();

    // GET /api/contacts?q=...&limit=...
    if (!contact_id) {
      const q = String(req.query?.q || '').trim();
      const tag_id_raw = String(req.query?.tag_id || '').trim();
      const tag_key = String(req.query?.tag_key || '').trim();
      const limit = Math.min(200, Math.max(1, Number(req.query?.limit || 50)));

      // Tag filter (for bulk enrollment)
      if (tag_id_raw || tag_key) {
        let tag_id = tag_id_raw || null;
        if (!tag_id && tag_key) {
          const { data: tagRow } = await supabase
            .from('crm_tags')
            .select('tag_id')
            .eq('unique_key', tag_key)
            .maybeSingle();
          tag_id = tagRow?.tag_id ? String(tagRow.tag_id) : null;
        }

        if (!tag_id) return res.status(404).json({ ok: false, error: 'Tag not found' });

        let tagQuery = supabase
          .from('crm_contact_tags')
          .select('contact_id, crm_contacts(contact_id, created_at, updated_at, first_name, last_name, email, phone_e164, lifecycle_stage, sms_opt_out, email_unsubscribed)')
          .eq('tag_id', tag_id)
          .order('created_at', { ascending: false })
          .limit(limit);

        if (q) {
          const safe = q.replace(/[%_]/g, '\\$&');
          tagQuery = tagQuery.or(
            [
              `crm_contacts.email.ilike.%${safe}%`,
              `crm_contacts.phone_e164.ilike.%${safe}%`,
              `crm_contacts.first_name.ilike.%${safe}%`,
              `crm_contacts.last_name.ilike.%${safe}%`,
              `crm_contacts.lifecycle_stage.ilike.%${safe}%`
            ].join(',')
          );
        }

        const { data: rows, error } = await tagQuery;
        if (error) return res.status(500).json({ ok: false, error: error.message || 'Contacts query failed' });

        const contacts = (rows || []).map((r) => r.crm_contacts).filter(Boolean);
        const normalized = contacts.map((c) => ({
          ...c,
          phone: c?.phone_e164 || null
        }));

        return res.status(200).json({ ok: true, tag_id, contacts: normalized });
      }

      let query = supabase
        .from('crm_contacts')
        .select('contact_id, created_at, updated_at, first_name, last_name, email, phone_e164, lifecycle_stage, sms_opt_out, email_unsubscribed')
        .order('updated_at', { ascending: false })
        .limit(limit);

      if (q) {
        const safe = q.replace(/[%_]/g, '\\$&');
        query = query.or(
          [
            `email.ilike.%${safe}%`,
            `phone_e164.ilike.%${safe}%`,
            `first_name.ilike.%${safe}%`,
            `last_name.ilike.%${safe}%`,
            `lifecycle_stage.ilike.%${safe}%`
          ].join(',')
        );
      }

      const { data: contacts, error } = await query;
      if (error) return res.status(500).json({ ok: false, error: error.message || 'Contacts query failed' });

      const normalized = (contacts || []).map((c) => ({
        ...c,
        phone: c?.phone_e164 || null
      }));

      return res.status(200).json({ ok: true, contacts: normalized });
    }

    const { data: contact, error } = await supabase
      .from('crm_contacts')
      .select('*')
      .eq('contact_id', contact_id)
      .single();

    if (error || !contact) return res.status(404).json({ ok: false, error: 'Not found' });

    // Keep UI compatibility (expects `phone`) while DB uses `phone_e164`.
    contact.phone = contact.phone_e164 || null;

    // Lifetime value (best-effort)
    let lifetime_value_cents = null;
    let purchaseEvents = null;
    try {
      const attrs = contact.attributes && typeof contact.attributes === 'object' ? contact.attributes : null;

      // Prefer cents fields if present
      const centsFromAttrs = getAttributeNumber(attrs, [
        'lifetime_value_cents',
        'ltv_cents',
        'total_spent_cents',
        'spent_cents'
      ]);

      if (centsFromAttrs != null) {
        lifetime_value_cents = Math.max(0, Math.round(Number(centsFromAttrs)));
      } else {
        // Try dollars fields
        const dollarsFromAttrs = getAttributeNumber(attrs, [
          'lifetime_value',
          'ltv',
          'total_spent',
          'spent'
        ]);
        if (dollarsFromAttrs != null) lifetime_value_cents = Math.max(0, Math.round(Number(dollarsFromAttrs) * 100));
      }

      // If still unknown, derive from purchase_completed events.
      if (lifetime_value_cents == null) {
        const { data: purchases } = await supabase
          .from('crm_events')
          .select('payload,occurred_at')
          .eq('contact_id', contact_id)
          .eq('event_type', 'purchase_completed')
          .order('occurred_at', { ascending: false })
          .limit(500);

        purchaseEvents = purchases || [];

        let sum = 0;
        for (const evt of purchases || []) {
          const p = evt?.payload && typeof evt.payload === 'object' ? evt.payload : {};
          const cents =
            (typeof p.amount_cents === 'number' && Number.isFinite(p.amount_cents) ? p.amount_cents : null) ??
            (typeof p.total_cents === 'number' && Number.isFinite(p.total_cents) ? p.total_cents : null) ??
            (typeof p.order_total_cents === 'number' && Number.isFinite(p.order_total_cents) ? p.order_total_cents : null);

          if (cents != null) {
            sum += Math.max(0, Math.round(Number(cents)));
            continue;
          }

          const dollars =
            parseMoneyToCents(p.amount) ??
            parseMoneyToCents(p.total) ??
            parseMoneyToCents(p.order_total) ??
            parseMoneyToCents(p.price);
          if (dollars != null) sum += Math.max(0, dollars);
        }

        lifetime_value_cents = sum;
      }
    } catch {
      // Non-fatal.
    }

    // Value items (interest + purchases)
    let value_items = [];
    try {
      const attrs = contact.attributes && typeof contact.attributes === 'object' ? contact.attributes : null;

      // Interest signals
      const { data: signals } = await supabase
        .from('crm_events')
        .select('event_type, occurred_at, payload')
        .eq('contact_id', contact_id)
        .in('event_type', ['lead_captured', 'quote_created'])
        .order('occurred_at', { ascending: false })
        .limit(200);

      for (const evt of signals || []) {
        value_items.push(...extractInterestItemsFromEvent(evt));
      }

      // Fallback interest from stored attributes (useful if events were backfilled or missing)
      const attrIntents = Array.isArray(attrs?.intents) ? attrs.intents : (attrs?.intent ? [attrs.intent] : []);
      for (const i of attrIntents || []) {
        const label = String(i || '').trim();
        if (!label) continue;
        value_items.push({ kind: 'interest', label, source: 'attributes', occurred_at: null });
      }

      // Purchases (reuse from LTV calc if present)
      const purchases = Array.isArray(purchaseEvents) ? purchaseEvents : null;
      if (purchases) {
        for (const evt of purchases) {
          value_items.push(...extractPurchaseItemsFromEvent({ ...evt, event_type: 'purchase_completed' }));
        }
      } else {
        const { data: purchases2 } = await supabase
          .from('crm_events')
          .select('event_type, occurred_at, payload')
          .eq('contact_id', contact_id)
          .eq('event_type', 'purchase_completed')
          .order('occurred_at', { ascending: false })
          .limit(200);
        for (const evt of purchases2 || []) {
          value_items.push(...extractPurchaseItemsFromEvent(evt));
        }
      }

      // Dedupe by kind+label
      const seen = new Set();
      value_items = value_items.filter((it) => {
        const k = `${it.kind}:${String(it.label || '').toLowerCase()}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    } catch {
      value_items = [];
    }

    const { data: tags } = await supabase
      .from('crm_contact_tags')
      .select('crm_tags(tag_id,name,unique_key)')
      .eq('contact_id', contact_id);

    const { data: categories } = await supabase
      .from('crm_contact_categories')
      .select('crm_categories(category_id,name,unique_key)')
      .eq('contact_id', contact_id);

    const { data: messages } = await supabase
      .from('crm_message_outbox')
      .select('outbox_id, created_at, channel, status, scheduled_at, provider, provider_message_id, campaign_id, campaign_step_id, enrollment_id, to_phone_e164, to_email, subject, text_body, html_body, attempts, last_error')
      .eq('contact_id', contact_id)
      .order('created_at', { ascending: false })
      .limit(100);

    // SMS log (best-effort from legacy log table, inbound + outbound).
    let smsLog = [];
    try {
      smsLog = await fetchSmsLogBestEffort(supabase, contact);
    } catch {
      smsLog = [];
    }

    // Inbound Email (best-effort from crm_events webhook log).
    let inboundEmail = [];
    try {
      inboundEmail = await fetchInboundEmailBestEffort(supabase, contact_id);
    } catch {
      inboundEmail = [];
    }

    const outboxProviderIds = new Set(
      (messages || []).map((m) => String(m?.provider_message_id || '').trim()).filter(Boolean)
    );
    const dedupedSmsLog = (smsLog || []).filter((m) => {
      const id = String(m?.provider_message_id || '').trim();
      return !id || !outboxProviderIds.has(id);
    });

    const mergedMessages = (messages || []).concat(dedupedSmsLog, inboundEmail || []).slice();
    mergedMessages.sort((a, b) => String(b?.created_at || '').localeCompare(String(a?.created_at || '')));

    let message_events = [];
    const outboxIds = Array.from(new Set((messages || []).map((m) => m?.outbox_id).filter(Boolean)));
    if (outboxIds.length) {
      const { data: events } = await supabase
        .from('crm_message_events')
        .select('outbox_id, created_at, event_type, provider, provider_payload')
        .in('outbox_id', outboxIds)
        .order('created_at', { ascending: false })
        .limit(500);
      message_events = events || [];
    }

    const { data: enrollments } = await supabase
      .from('crm_campaign_enrollments')
      .select('enrollment_id, campaign_id, status, enrolled_at, updated_at, current_step_index, crm_campaigns(name,status)')
      .eq('contact_id', contact_id)
      .order('enrolled_at', { ascending: false })
      .limit(100);

    return res.status(200).json({
      ok: true,
      contact,
      metrics: {
        lifetime_value_cents: lifetime_value_cents == null ? null : lifetime_value_cents,
        lifetime_value_usd: lifetime_value_cents == null ? null : Number((lifetime_value_cents / 100).toFixed(2))
      },
      value_items,
      tags: (tags || []).map((r) => r.crm_tags).filter(Boolean),
      categories: (categories || []).map((r) => r.crm_categories).filter(Boolean),
      messages: mergedMessages,
      message_events,
      enrollments: enrollments || []
    });
  }

  // POST /api/contacts (upsert by email/phone)
  if (req.method === 'POST') {
    const { contact } = req.body || {};
    const result = await upsertContact({ contact, ip, userAgent });
    if (!result.ok) return res.status(400).json(result);
    return res.status(200).json(result);
  }

  // PATCH /api/contacts (basic lifecycle + opt-outs)
  if (req.method === 'PATCH') {
    const body = req.body || {};
    const contact_id = String(body.contact_id || '').trim();
    if (!contact_id) return res.status(400).json({ ok: false, error: 'Missing contact_id' });

    const patch = {};

    if ('lifecycle_stage' in body) {
      const v = body.lifecycle_stage;
      patch.lifecycle_stage = v == null ? null : (String(v).trim() || null);
    }

    const wantsSmsOptOut = body.sms_opt_out === true;
    const wantsEmailUnsub = body.email_unsubscribed === true;

    if ('sms_opt_out' in body) {
      if (wantsSmsOptOut) {
        patch.sms_opt_out = true;
        patch.sms_opt_out_at = new Date().toISOString();
        patch.sms_marketing_opt_in = false;
      } else if (body.sms_opt_out === false) {
        patch.sms_opt_out = false;
        patch.sms_opt_out_at = null;
      }
    }

    if ('email_unsubscribed' in body) {
      if (wantsEmailUnsub) {
        patch.email_unsubscribed = true;
        patch.email_unsubscribed_at = new Date().toISOString();
        patch.email_marketing_opt_in = false;
      } else if (body.email_unsubscribed === false) {
        patch.email_unsubscribed = false;
        patch.email_unsubscribed_at = null;
      }
    }

    if ('sms_marketing_opt_in' in body) {
      if (body.sms_marketing_opt_in === true && !wantsSmsOptOut) {
        patch.sms_marketing_opt_in = true;
        patch.sms_opt_out = false;
        patch.sms_opt_out_at = null;
      } else if (body.sms_marketing_opt_in === false) {
        patch.sms_marketing_opt_in = false;
      }
    }

    if ('email_marketing_opt_in' in body) {
      if (body.email_marketing_opt_in === true && !wantsEmailUnsub) {
        patch.email_marketing_opt_in = true;
        patch.email_unsubscribed = false;
        patch.email_unsubscribed_at = null;
      } else if (body.email_marketing_opt_in === false) {
        patch.email_marketing_opt_in = false;
      }
    }

    patch.updated_at = new Date().toISOString();

    const { data, error } = await supabase
      .from('crm_contacts')
      .update(patch)
      .eq('contact_id', contact_id)
      .select('*')
      .single();

    if (error || !data) return res.status(500).json({ ok: false, error: error?.message || 'Update failed' });

    await audit({
      action: 'contact.patch',
      entity_type: 'crm_contacts',
      entity_id: contact_id,
      details: patch,
      ip,
      userAgent
    });

    return res.status(200).json({ ok: true, contact: data });
  }

  return res.status(405).json({ ok: false, error: 'Method not allowed' });
}
