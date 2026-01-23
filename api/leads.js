import { applyCors } from './_lib/cors.js';
import crypto from 'crypto';
import { sha256Hex, randomToken, nowIso, getTodayUtc } from './_lib/crypto.js';
import {
  normalizeEmail,
  isLikelyValidEmail,
  normalizeUsPhoneToE164,
  isLikelyValidZip,
  normalizeZip,
  normalizeFirstName,
  normalizeIntent
} from './_lib/validation.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';
import { getClientIp, getBaseUrl } from './_lib/request.js';
import { checkRateLimit } from './_lib/rateLimit.js';
import { sendLeadSms, sendLeadEmail } from './_lib/messaging.js';
import { ingestCrmEvent } from './_lib/campaign-engine.js';

const RATE_LIMIT = {
  windowMs: 60 * 60 * 1000,
  maxPerIpPerWindow: 20
};

const CONSENT_VERSION = 'lead-intake-v1';

function safeJson(input, maxLen = 5000) {
  if (input == null) return null;
  try {
    const s = typeof input === 'string' ? input : JSON.stringify(input);
    if (s.length > maxLen) return s.slice(0, maxLen);
    return s;
  } catch {
    return null;
  }
}

function normalizeUtm(value) {
  const v = String(value || '').trim();
  return v ? v.slice(0, 200) : null;
}

function normalizeIntents(intentsRaw, primaryIntent) {
  const out = [];
  const seen = new Set();

  const arr = Array.isArray(intentsRaw) ? intentsRaw : (intentsRaw ? [intentsRaw] : []);
  for (const item of arr) {
    const norm = normalizeIntent(item);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
  }

  const primary = normalizeIntent(primaryIntent);
  if (primary && !seen.has(primary)) out.unshift(primary);

  return out;
}

function mergeFunnelState(existing, extras) {
  const base = (existing && typeof existing === 'object' && !Array.isArray(existing)) ? existing : {};
  const add = (extras && typeof extras === 'object' && !Array.isArray(extras)) ? extras : {};
  return { ...base, ...add };
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'GET,POST,OPTIONS' });

  if (req.method === 'OPTIONS') return res.status(200).end();

  // Server reconciliation: GET /api/leads?token=...
  if (req.method === 'GET') {
    try {
      const token = String(req.query?.token || '').trim();
      if (!token) return res.status(400).json({ ok: false, error: 'Missing token' });

      const supabase = getSupabaseServiceClient();
      const { data, error } = await supabase
        .from('leads')
        .select(
          'lead_id, created_at, first_name, phone, email, zip, intent, utm_source, utm_medium, utm_campaign, utm_content, utm_term, landing_path, referrer, funnel_state_json, resume_token, last_seen_at, status'
        )
        .eq('resume_token', token)
        .single();

      if (error || !data) {
        return res.status(404).json({ ok: false, error: 'Not found' });
      }

      return res.status(200).json({ ok: true, lead: data });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message || 'Internal error' });
    }
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  const ip = getClientIp(req);
  const rl = checkRateLimit({
    key: `leads:${ip}`,
    limit: RATE_LIMIT.maxPerIpPerWindow,
    windowMs: RATE_LIMIT.windowMs
  });

  if (!rl.ok) {
    res.setHeader('Retry-After', Math.ceil(rl.resetMs / 1000));
    return res.status(429).json({ ok: false, error: 'Rate limit exceeded' });
  }

  try {
    const body = req.body || {};

    // Honeypot (bots fill hidden fields)
    const honeypot = String(body.company || body.website || '').trim();
    if (honeypot) {
      return res.status(200).json({ ok: true, skipped: true });
    }

    const first_name = normalizeFirstName(body.first_name);
    const email = normalizeEmail(body.email);
    const phone = normalizeUsPhoneToE164(body.phone);
    const zip = normalizeZip(body.zip);
    const intent = normalizeIntent(body.intent);

    const marketing_opt_in = Boolean(body.marketing_opt_in);

    if (!first_name || !email || !phone || !intent) {
      return res.status(400).json({
        ok: false,
        error: 'Missing required fields: first_name, email, phone, intent'
      });
    }

    if (!isLikelyValidEmail(email)) {
      return res.status(400).json({ ok: false, error: 'Invalid email' });
    }

    if (!phone) {
      return res.status(400).json({ ok: false, error: 'Invalid phone (US default, E.164 required)' });
    }

    if (!isLikelyValidZip(zip)) {
      return res.status(400).json({ ok: false, error: 'Invalid zip' });
    }

    const utm_source = normalizeUtm(body.utm_source);
    const utm_medium = normalizeUtm(body.utm_medium);
    const utm_campaign = normalizeUtm(body.utm_campaign);
    const utm_content = normalizeUtm(body.utm_content);
    const utm_term = normalizeUtm(body.utm_term);
    const landing_path = normalizeUtm(body.landing_path);
    const referrer = normalizeUtm(body.referrer);

    const intents = normalizeIntents(body.intents, intent);

    // Store funnel state as JSON string (DB column is text). Merge in normalized intents.
    const funnelStateObj = mergeFunnelState(body.funnel_state_json, {
      intents: intents.length ? intents : undefined
    });
    const funnel_state_json = safeJson(funnelStateObj, 20000);

    const client_id = String(body.client_id || '').trim() || null;
    const today = getTodayUtc();

    const idempotency_key = client_id
      ? sha256Hex(`client:${client_id}`)
      : sha256Hex(`ep:${email}|${phone}|${today}`);

    const supabase = getSupabaseServiceClient();

    // Look up existing record to keep resume token stable across retries.
    const { data: existing } = await supabase
      .from('leads')
      .select('lead_id, resume_token')
      .eq('idempotency_key', idempotency_key)
      .maybeSingle();

    const lead_id = existing?.lead_id || crypto.randomUUID();
    const resume_token = existing?.resume_token || randomToken(24);

    const createdAt = nowIso();

    const record = {
      lead_id,
      created_at: createdAt,
      first_name,
      phone,
      email,
      zip,
      intent,
      utm_source,
      utm_medium,
      utm_campaign,
      utm_content,
      utm_term,
      landing_path,
      referrer,
      funnel_state_json,
      resume_token,
      last_seen_at: createdAt,
      status: 'new',
      idempotency_key,
      consent_version: CONSENT_VERSION,
      sms_marketing_opt_in: marketing_opt_in,
      email_marketing_opt_in: marketing_opt_in,
      marketing_opt_in_at: marketing_opt_in ? createdAt : null,
      marketing_opt_in_source: marketing_opt_in ? (landing_path || 'landing') : null
    };

    // Upsert on idempotency_key (requires unique index in Supabase).
    const { data: saved, error: upsertError } = await supabase
      .from('leads')
      .upsert(record, { onConflict: 'idempotency_key' })
      .select('lead_id, resume_token')
      .single();

    if (upsertError) {
      console.error('[Leads] Upsert error:', upsertError);
      const msg = String(upsertError.message || 'Failed to persist lead');
      if (msg.toLowerCase().includes('no unique') && msg.toLowerCase().includes('on conflict')) {
        throw new Error(
          'Supabase schema missing required unique index for idempotency. Run db/schema.ecosystem-required.sql in Supabase SQL editor (needs leads_idempotency_key_uidx on leads.idempotency_key).'
        );
      }
      throw new Error(msg);
    }

    const baseUrl = getBaseUrl(req);
    const resumeUrl = `${baseUrl}/resume?token=${encodeURIComponent(saved.resume_token)}`;

    // Fire operational CRM triggers. This must not block lead capture.
    let crm_event = null;
    try {
      const intake_form = String(body.intake_form || body.form_key || body.form || '').trim() || null;
      const source = String(body.source || body.frontend || body.front_end || 'website').trim() || null;

      crm_event = await ingestCrmEvent({
        event_type: 'lead_captured',
        source,
        occurred_at: createdAt,
        idempotency_key: `lead:${idempotency_key}`,
        base_url: baseUrl,
        ip,
        userAgent: req.headers['user-agent'] || null,
        contact: {
          first_name,
          email,
          phone,
          sms_marketing_opt_in: marketing_opt_in,
          email_marketing_opt_in: marketing_opt_in,
          sources: source ? [source] : null,
          attributes: {
            lead_id,
            intent,
            zip,
            landing_path,
            referrer,
            utm_source,
            utm_medium,
            utm_campaign,
            utm_content,
            utm_term
          }
        },
        payload: {
          intake_table: 'leads',
          intake_form,
          lead_id,
          resume_token: saved.resume_token,
          intent,
          intents: intents.length ? intents : null,
          zip,
          landing_path,
          referrer,
          utm_source,
          utm_medium,
          utm_campaign,
          utm_content,
          utm_term
        },
        actor_type: 'system',
        actor_id: 'api.leads'
      });
    } catch (e) {
      crm_event = { ok: false, error: e?.message || 'CRM event error' };
    }

    // Notifications are non-blocking from a product POV; failures should not block capture.
    const notifications = { sms: null, email: null };

    // SMS: only send if user explicitly opted in.
    if (marketing_opt_in) {
      try {
        notifications.sms = await sendLeadSms({
          to: phone,
          message: `Home2Smart: Thanks ${first_name} — we got your request. Your guide: ${resumeUrl} Reply STOP to opt out.`
        });
      } catch (e) {
        notifications.sms = { ok: false, error: e.message };
      }
    } else {
      notifications.sms = { ok: false, skipped: true, reason: 'marketing_opt_in=false' };
    }

    // Email: always attempt to send a simple confirmation (transactional), if SendGrid is configured.
    try {
      const optOutLine = marketing_opt_in
        ? 'Opt-out: reply STOP to stop texts and reply UNSUBSCRIBE to stop emails.'
        : 'Opt-out: reply UNSUBSCRIBE to stop emails.';

      notifications.email = await sendLeadEmail({
        to: email,
        subject: 'We got your request — your Home2Smart link',
        text: `Hi ${first_name},\n\nThanks — we got your information. Here’s your access link:\n${resumeUrl}\n\nIf you’re working on something specific, we’ll reach out with details.\n\n${optOutLine}\n\n— Home2Smart`
      });
    } catch (e) {
      notifications.email = { ok: false, error: e.message };
    }

    return res.status(200).json({
      ok: true,
      lead_id: saved.lead_id,
      resume_token: saved.resume_token,
      resume_url: resumeUrl,
      notifications,
      crm_event
    });
  } catch (error) {
    console.error('[Leads] Error:', error);
    return res.status(500).json({ ok: false, error: error.message || 'Internal server error' });
  }
}
