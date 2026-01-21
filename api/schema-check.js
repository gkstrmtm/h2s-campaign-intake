import { applyCors } from './_lib/cors.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';
import { requireCrmDevAuth } from './_lib/auth.js';

async function checkTable(supabase, table, selectExpr) {
  try {
    const { error } = await supabase.from(table).select(selectExpr).limit(1);
    if (error) {
      return {
        table,
        ok: false,
        error: error.message || String(error),
        code: error.code || null
      };
    }
    return { table, ok: true };
  } catch (e) {
    return { table, ok: false, error: e?.message || String(e), code: null };
  }
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'GET,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  const auth = requireCrmDevAuth(req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });

  const supabase = getSupabaseServiceClient();

  const required = [
    // Lead intake + guide
    { table: 'leads', select: 'lead_id,resume_token,intent,created_at' },
    { table: 'resources', select: 'resource_id,title,pillar,status' },
    { table: 'lead_resource_deliveries', select: 'delivery_id,lead_id,resource_id,channel,delivered_at' },

    // CRM core
    { table: 'crm_contacts', select: 'contact_id,created_at,updated_at' },
    { table: 'crm_tags', select: 'tag_id,name,unique_key' },
    { table: 'crm_contact_tags', select: 'contact_id,tag_id,created_at' },
    { table: 'crm_categories', select: 'category_id,name,unique_key' },
    { table: 'crm_contact_categories', select: 'contact_id,category_id,created_at' },
    { table: 'crm_events', select: 'event_id,event_type,occurred_at' },
    { table: 'crm_template_sets', select: 'template_set_id,name,kind,updated_at' },
    { table: 'crm_template_versions', select: 'template_version_id,template_set_id,version_number,channel' },
    { table: 'crm_campaigns', select: 'campaign_id,name,status,updated_at' },
    { table: 'crm_campaign_steps', select: 'campaign_step_id,campaign_id,step_index,channel,schedule_mode' },
    { table: 'crm_campaign_enrollments', select: 'enrollment_id,campaign_id,contact_id,status' },
    { table: 'crm_message_outbox', select: 'outbox_id,contact_id,channel,status,scheduled_at' },
    { table: 'crm_message_events', select: 'message_event_id,outbox_id,event_type,created_at' },
    { table: 'crm_brand_resources', select: 'resource_id,kind,name,is_active' },
    { table: 'crm_audit_log', select: 'audit_id,created_at,action' },
    { table: 'crm_ai_recommendations', select: 'recommendation_id,contact_id,created_at' },

    // Legacy marketing/comms tables used by send-* endpoints
    { table: 'sms_consents', select: 'id,phone,consent_type,consented_at,is_active' },
    { table: 'h2s_users', select: 'id,phone,sms_opt_out,email_unsubscribed' },
    { table: 'h2s_sms_log', select: 'id,phone,status,created_at' },
    { table: 'h2s_email_templates', select: 'id,template_key,is_active' },
    { table: 'email_messages', select: 'id,to_email,subject,status,created_at' },
    { table: 'h2s_orders', select: 'id,last_email_sent_at,last_email_type' },
    { table: 'h2s_quote_requests', select: 'quote_id,customer_email,status,created_at' }
  ];

  const results = [];
  for (const r of required) {
    // eslint-disable-next-line no-await-in-loop
    results.push(await checkTable(supabase, r.table, r.select));
  }

  const missing = results.filter((r) => !r.ok);

  return res.status(200).json({
    ok: true,
    auth_mode: auth.mode || null,
    totals: { checked: results.length, ok: results.length - missing.length, missing: missing.length },
    results,
    missing_tables: missing.map((m) => m.table)
  });
}
