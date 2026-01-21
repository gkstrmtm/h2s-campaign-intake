import { getSupabaseServiceClient } from './supabase.js';
import { getOpenAiClient, getOpenAiModel } from './openai.js';

function redactContact(contact) {
  const mode = (process.env.AI_PII_MODE || 'redact').toLowerCase();
  if (mode === 'allow') return contact;

  // Default: redact direct identifiers.
  return {
    contact_id: contact.contact_id,
    first_name: contact.first_name || null,
    lifecycle_stage: contact.lifecycle_stage || null,
    sms_marketing_opt_in: !!contact.sms_marketing_opt_in,
    sms_opt_out: !!contact.sms_opt_out,
    email_marketing_opt_in: !!contact.email_marketing_opt_in,
    email_unsubscribed: !!contact.email_unsubscribed,
    attributes: contact.attributes || {}
  };
}

function coerceArray(x, max = 50) {
  if (!Array.isArray(x)) return [];
  return x.slice(0, max);
}

export async function generateRecommendations({ contactId }) {
  const supabase = getSupabaseServiceClient();

  const { data: contact } = await supabase
    .from('crm_contacts')
    .select('*')
    .eq('contact_id', contactId)
    .single();

  if (!contact) return { ok: false, error: 'Contact not found' };

  const { data: events } = await supabase
    .from('crm_events')
    .select('event_type, occurred_at, source, payload')
    .eq('contact_id', contactId)
    .order('occurred_at', { ascending: false })
    .limit(50);

  const { data: messages } = await supabase
    .from('crm_message_outbox')
    .select('channel, status, scheduled_at, created_at, campaign_id, campaign_step_id')
    .eq('contact_id', contactId)
    .order('created_at', { ascending: false })
    .limit(50);

  const context = {
    contact: redactContact(contact),
    recent_events: coerceArray(events, 50),
    recent_messages: coerceArray(messages, 50)
  };

  const client = getOpenAiClient();
  const model = getOpenAiModel();

  const system =
    'You are an AI assistant for a CRM + marketing automation platform. ' +
    'Return concise, explainable recommendations for next actions. ' +
    'Do not invent facts. Use only the provided context.';

  const user = {
    task: 'Recommend next-best actions for this contact',
    output_schema: {
      recommendations: [
        {
          type: 'next_message | tag_change | enroll_campaign | timing_optimization | content_optimization',
          title: 'short human-readable title',
          explanation: 'why this is recommended (based on context)',
          action: { any: 'json payload describing the action' },
          confidence: 'low | medium | high'
        }
      ]
    },
    context
  };

  const resp = await client.chat.completions.create({
    model,
    temperature: 0.2,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: JSON.stringify(user) }
    ]
  });

  const raw = resp.choices?.[0]?.message?.content || '{}';
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = { recommendations: [] };
  }

  const recommendations = Array.isArray(parsed.recommendations) ? parsed.recommendations : [];

  // Persist for audit/UX.
  await supabase.from('crm_ai_recommendations').insert({
    contact_id: contactId,
    model,
    pii_mode: (process.env.AI_PII_MODE || 'redact').toLowerCase(),
    recommendations,
    source_context: context
  });

  return { ok: true, contact_id: contactId, model, recommendations };
}
