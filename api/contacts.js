import { applyCors } from './_lib/cors.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';
import { getClientIp } from './_lib/request.js';
import { requireCrmDevAuth } from './_lib/auth.js';
import { upsertContact, audit } from './_lib/crm.js';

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
      const limit = Math.min(200, Math.max(1, Number(req.query?.limit || 50)));

      let query = supabase
        .from('crm_contacts')
        .select('contact_id, created_at, updated_at, first_name, last_name, email, phone, lifecycle_stage, sms_opt_out, email_unsubscribed')
        .order('updated_at', { ascending: false })
        .limit(limit);

      if (q) {
        const safe = q.replace(/[%_]/g, '\\$&');
        query = query.or(
          [
            `email.ilike.%${safe}%`,
            `phone.ilike.%${safe}%`,
            `first_name.ilike.%${safe}%`,
            `last_name.ilike.%${safe}%`,
            `lifecycle_stage.ilike.%${safe}%`
          ].join(',')
        );
      }

      const { data: contacts, error } = await query;
      if (error) return res.status(500).json({ ok: false, error: error.message || 'Contacts query failed' });

      return res.status(200).json({ ok: true, contacts: contacts || [] });
    }

    const { data: contact, error } = await supabase
      .from('crm_contacts')
      .select('*')
      .eq('contact_id', contact_id)
      .single();

    if (error || !contact) return res.status(404).json({ ok: false, error: 'Not found' });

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

    let message_events = [];
    const outboxIds = Array.from(new Set((messages || []).map((m) => m?.outbox_id).filter(Boolean)));
    if (outboxIds.length) {
      const { data: events } = await supabase
        .from('crm_message_events')
        .select('outbox_id, created_at, event_type, provider')
        .in('outbox_id', outboxIds)
        .order('created_at', { ascending: false })
        .limit(500);
      message_events = events || [];
    }

    return res.status(200).json({
      ok: true,
      contact,
      tags: (tags || []).map((r) => r.crm_tags).filter(Boolean),
      categories: (categories || []).map((r) => r.crm_categories).filter(Boolean),
      messages: messages || [],
      message_events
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

    if (body.lifecycle_stage) patch.lifecycle_stage = String(body.lifecycle_stage).trim();

    if (body.sms_opt_out === true) {
      patch.sms_opt_out = true;
      patch.sms_opt_out_at = new Date().toISOString();
      patch.sms_marketing_opt_in = false;
    }

    if (body.email_unsubscribed === true) {
      patch.email_unsubscribed = true;
      patch.email_unsubscribed_at = new Date().toISOString();
      patch.email_marketing_opt_in = false;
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
