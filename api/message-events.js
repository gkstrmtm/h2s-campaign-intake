import { applyCors } from './_lib/cors.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';
import { requireCrmDevAuth } from './_lib/auth.js';
import { getClientIp } from './_lib/request.js';
import { audit, nowIso } from './_lib/crm.js';

function normalizeEventType(type) {
  const t = String(type || '').toLowerCase().trim();
  if (['sent', 'delivered', 'opened', 'clicked', 'failed'].includes(t)) return t;
  // Provider aliases
  if (t === 'open') return 'opened';
  if (t === 'click') return 'clicked';
  if (t === 'delivery') return 'delivered';
  return null;
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'POST,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();

  const auth = requireCrmDevAuth(req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });

  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  const supabase = getSupabaseServiceClient();
  const ip = getClientIp(req);
  const userAgent = req.headers['user-agent'] || null;

  try {
    const body = req.body || {};

    const outbox_id = String(body.outbox_id || '').trim();
    const provider = body.provider ? String(body.provider).trim() : null;
    const provider_message_id = body.provider_message_id ? String(body.provider_message_id).trim() : null;
    const event_type = normalizeEventType(body.event_type);

    if (!outbox_id && !provider_message_id) {
      return res.status(400).json({ ok: false, error: 'Provide outbox_id or provider_message_id' });
    }
    if (!event_type) return res.status(400).json({ ok: false, error: 'Invalid event_type' });

    let msg = null;

    if (outbox_id) {
      const { data } = await supabase
        .from('crm_message_outbox')
        .select('*')
        .eq('outbox_id', outbox_id)
        .single();
      msg = data || null;
    } else {
      const { data } = await supabase
        .from('crm_message_outbox')
        .select('*')
        .eq('provider_message_id', provider_message_id)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      msg = data || null;
    }

    if (!msg) return res.status(404).json({ ok: false, error: 'Message not found' });

    // Insert message event.
    await supabase.from('crm_message_events').insert({
      outbox_id: msg.outbox_id,
      contact_id: msg.contact_id,
      event_type,
      provider,
      provider_payload: body.provider_payload && typeof body.provider_payload === 'object' ? body.provider_payload : {}
    });

    // Update outbox status (only move forward).
    const precedence = { queued: 0, sending: 1, sent: 2, delivered: 3, opened: 4, clicked: 5, failed: 99, skipped: 99 };
    const current = String(msg.status || 'queued');
    const next = event_type;

    let patch = { updated_at: nowIso() };

    if (provider && !msg.provider) patch.provider = provider;
    if (provider_message_id && !msg.provider_message_id) patch.provider_message_id = provider_message_id;

    if ((precedence[next] ?? 0) > (precedence[current] ?? 0)) {
      patch.status = next;
    }

    await supabase
      .from('crm_message_outbox')
      .update(patch)
      .eq('outbox_id', msg.outbox_id);

    // Also emit behavioral events for triggers/AI.
    if (event_type === 'opened' || event_type === 'clicked') {
      await supabase.from('crm_events').insert({
        occurred_at: nowIso(),
        contact_id: msg.contact_id,
        event_type: event_type === 'opened' ? 'message_opened' : 'link_clicked',
        source: provider,
        payload: {
          outbox_id: msg.outbox_id,
          campaign_id: msg.campaign_id,
          campaign_step_id: msg.campaign_step_id,
          provider_message_id: msg.provider_message_id
        }
      });
    }

    await audit({
      action: 'message_event.ingest',
      entity_type: 'crm_message_outbox',
      entity_id: msg.outbox_id,
      details: { event_type, provider },
      ip,
      userAgent
    });

    return res.status(200).json({ ok: true, outbox_id: msg.outbox_id, status: patch.status || msg.status });
  } catch (e) {
    console.error('[message-events] error', e);
    return res.status(500).json({ ok: false, error: e.message || 'Internal error' });
  }
}
