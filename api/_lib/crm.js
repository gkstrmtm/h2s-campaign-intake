import crypto from 'crypto';
import { getSupabaseServiceClient } from './supabase.js';
import { normalizeEmail, normalizeUsPhoneToE164 } from './validation.js';

export function nowIso() {
  return new Date().toISOString();
}

export function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // Extremely old runtimes only; Vercel Node 18+ should have randomUUID.
  return String(Math.random()).slice(2) + String(Date.now());
}

export function normalizeContactInput(input = {}) {
  const email = normalizeEmail(input.email);
  const phone_e164 = normalizeUsPhoneToE164(input.phone || input.phone_e164);

  return {
    first_name: input.first_name ? String(input.first_name).trim().slice(0, 120) : null,
    last_name: input.last_name ? String(input.last_name).trim().slice(0, 120) : null,
    email: email || null,
    phone_e164: phone_e164 || null,
    lifecycle_stage: input.lifecycle_stage ? String(input.lifecycle_stage).trim() : null,

    sms_marketing_opt_in: input.sms_marketing_opt_in === true,
    email_marketing_opt_in: input.email_marketing_opt_in === true,

    sources: Array.isArray(input.sources) ? input.sources : null,
    attributes: input.attributes && typeof input.attributes === 'object' ? input.attributes : null
  };
}

export async function upsertContact({ contact, ip, userAgent } = {}) {
  const supabase = getSupabaseServiceClient();
  const c = normalizeContactInput(contact || {});

  if (!c.email && !c.phone_e164) {
    return { ok: false, error: 'Contact requires email or phone' };
  }

  // Attempt lookup by email, else phone.
  let existing = null;
  if (c.email) {
    const { data } = await supabase
      .from('crm_contacts')
      .select('*')
      .ilike('email', c.email)
      .maybeSingle();
    existing = data || null;
  }

  if (!existing && c.phone_e164) {
    const { data } = await supabase
      .from('crm_contacts')
      .select('*')
      .eq('phone_e164', c.phone_e164)
      .maybeSingle();
    existing = data || null;
  }

  const patch = {
    updated_at: nowIso(),
    ...(c.first_name ? { first_name: c.first_name } : {}),
    ...(c.last_name ? { last_name: c.last_name } : {}),
    ...(c.email ? { email: c.email } : {}),
    ...(c.phone_e164 ? { phone_e164: c.phone_e164 } : {}),
    ...(c.lifecycle_stage ? { lifecycle_stage: c.lifecycle_stage } : {}),
    ...(c.sources ? { sources: c.sources } : {}),
    ...(c.attributes ? { attributes: c.attributes } : {})
  };

  // Opt-in signals are additive; do not allow opt-in=false to erase history.
  if (c.sms_marketing_opt_in) {
    patch.sms_marketing_opt_in = true;
    patch.sms_marketing_opt_in_at = nowIso();
    patch.sms_opt_out = false;
    patch.sms_opt_out_at = null;
  }

  if (c.email_marketing_opt_in) {
    patch.email_marketing_opt_in = true;
    patch.email_marketing_opt_in_at = nowIso();
    patch.email_unsubscribed = false;
    patch.email_unsubscribed_at = null;
  }

  let saved = null;

  if (existing?.contact_id) {
    const { data, error } = await supabase
      .from('crm_contacts')
      .update(patch)
      .eq('contact_id', existing.contact_id)
      .select('*')
      .single();

    if (error) return { ok: false, error: error.message || 'Failed to update contact' };
    saved = data;
  } else {
    const insert = {
      created_at: nowIso(),
      ...patch,
      // Ensure boolean defaults are correct.
      sms_marketing_opt_in: !!patch.sms_marketing_opt_in,
      email_marketing_opt_in: !!patch.email_marketing_opt_in
    };

    const { data, error } = await supabase
      .from('crm_contacts')
      .insert(insert)
      .select('*')
      .single();

    if (error) return { ok: false, error: error.message || 'Failed to create contact' };
    saved = data;
  }

  await audit({
    action: existing ? 'contact.upsert.update' : 'contact.upsert.create',
    entity_type: 'crm_contacts',
    entity_id: saved.contact_id,
    details: { email: saved.email, phone_e164: saved.phone_e164 },
    ip,
    userAgent
  });

  return { ok: true, contact: saved };
}

export async function audit({ action, entity_type, entity_id, details, ip, userAgent, actor_type = 'system', actor_id = 'api' }) {
  try {
    const supabase = getSupabaseServiceClient();
    await supabase.from('crm_audit_log').insert({
      actor_type,
      actor_id,
      action,
      entity_type,
      entity_id: entity_id ? String(entity_id) : null,
      ip: ip ? String(ip) : null,
      user_agent: userAgent ? String(userAgent) : null,
      details: details && typeof details === 'object' ? details : {}
    });
  } catch {
    // Non-blocking.
  }
}

export function renderVars(template, vars) {
  let out = String(template || '');
  const data = vars && typeof vars === 'object' ? vars : {};

  Object.keys(data).forEach((key) => {
    const safeKey = String(key);
    const value = data[key] == null ? '' : String(data[key]);
    out = out.replace(new RegExp(`\\{${safeKey}\\}`, 'g'), value);
  });

  return out;
}
