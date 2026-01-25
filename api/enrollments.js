import { applyCors } from './_lib/cors.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';
import { requireCrmDevAuth } from './_lib/auth.js';
import { getClientIp } from './_lib/request.js';
import { audit, nowIso } from './_lib/crm.js';

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'POST,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();

  const auth = requireCrmDevAuth(req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });

  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  const supabase = getSupabaseServiceClient();
  const ip = getClientIp(req);
  const userAgent = req.headers['user-agent'] || null;

  const body = req.body || {};
  const action = String(body.action || '').trim().toLowerCase();

  if (action !== 'stop') return res.status(400).json({ ok: false, error: 'Unknown action' });

  const enrollment_id = String(body.enrollment_id || '').trim();
  if (!enrollment_id) return res.status(400).json({ ok: false, error: 'Missing enrollment_id' });

  const { data: enrollment, error: enrollmentErr } = await supabase
    .from('crm_campaign_enrollments')
    .select('*')
    .eq('enrollment_id', enrollment_id)
    .single();

  if (enrollmentErr || !enrollment) {
    return res.status(404).json({ ok: false, error: enrollmentErr?.message || 'Enrollment not found' });
  }

  const now = nowIso();

  await supabase
    .from('crm_campaign_enrollments')
    .update({ status: 'stopped', updated_at: now })
    .eq('enrollment_id', enrollment_id);

  // Cancel queued messages that haven't been sent yet.
  const { data: queued } = await supabase
    .from('crm_message_outbox')
    .select('outbox_id')
    .eq('enrollment_id', enrollment_id)
    .eq('status', 'queued')
    .limit(500);

  const outboxIds = (queued || []).map((r) => r.outbox_id).filter(Boolean);

  if (outboxIds.length) {
    await supabase
      .from('crm_message_outbox')
      .update({ status: 'skipped', last_error: 'enrollment_stopped', updated_at: now })
      .in('outbox_id', outboxIds);

    // Best-effort events for auditability.
    try {
      await supabase.from('crm_message_events').insert(
        outboxIds.map((outbox_id) => ({
          outbox_id,
          contact_id: enrollment.contact_id,
          event_type: 'skipped',
          provider: null,
          provider_payload: { reason: 'enrollment_stopped', enrollment_id }
        }))
      );
    } catch {
      // Non-fatal.
    }
  }

  await audit({
    action: 'enrollment.stop',
    entity_type: 'crm_campaign_enrollments',
    entity_id: enrollment_id,
    details: { campaign_id: enrollment.campaign_id, contact_id: enrollment.contact_id, canceled_outbox: outboxIds.length },
    ip,
    userAgent,
    actor_type: auth.mode === 'internal' ? 'api_key' : 'system',
    actor_id: auth.mode || 'api'
  });

  return res.status(200).json({ ok: true, enrollment_id, status: 'stopped', canceled_outbox: outboxIds.length });
}
