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
  const action = String(body.action || '').trim();

  if (action === 'retry') {
    const outbox_id = String(body.outbox_id || '').trim();
    if (!outbox_id) return res.status(400).json({ ok: false, error: 'Missing outbox_id' });

    const { data: msg, error } = await supabase
      .from('crm_message_outbox')
      .select('*')
      .eq('outbox_id', outbox_id)
      .single();

    if (error || !msg) return res.status(404).json({ ok: false, error: 'Outbox message not found' });

    const status = String(msg.status || '').toLowerCase();
    if (!['failed', 'skipped'].includes(status)) {
      return res.status(400).json({
        ok: false,
        error: 'Only failed/skipped messages can be retried',
        status
      });
    }

    const scheduled_at = nowIso();

    await supabase
      .from('crm_message_outbox')
      .update({
        status: 'queued',
        scheduled_at,
        updated_at: nowIso(),
        last_error: null,
        provider: null,
        provider_message_id: null
      })
      .eq('outbox_id', outbox_id);

    await supabase.from('crm_message_events').insert({
      outbox_id,
      contact_id: msg.contact_id,
      event_type: 'retry_queued',
      provider: null,
      provider_payload: { from_status: status, requested_at: scheduled_at }
    });

    await audit({
      action: 'outbox.retry',
      entity_type: 'crm_message_outbox',
      entity_id: outbox_id,
      details: { from_status: status, channel: msg.channel },
      ip,
      userAgent,
      actor_type: auth.mode === 'internal' ? 'api_key' : 'system',
      actor_id: auth.mode || 'api'
    });

    return res.status(200).json({ ok: true, outbox_id, status: 'queued', scheduled_at });
  }

  return res.status(400).json({ ok: false, error: 'Unknown action' });
}
