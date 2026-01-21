import crypto from 'crypto';
import { applyCors } from './_lib/cors.js';
import { getBaseUrl, getClientIp } from './_lib/request.js';
import { requireCrmDevAuth } from './_lib/auth.js';
import { ingestCrmEvent } from './_lib/campaign-engine.js';

function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return String(Math.random()).slice(2) + String(Date.now());
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'POST,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();

  const auth = requireCrmDevAuth(req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });

  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  const ip = getClientIp(req);
  const userAgent = req.headers['user-agent'] || null;

  try {
    const body = req.body || {};
    const event_type = String(body.event_type || '').trim();
    if (!event_type) return res.status(400).json({ ok: false, error: 'Missing event_type' });

    const idempotency_key = body.idempotency_key ? String(body.idempotency_key).trim() : null;
    const result = await ingestCrmEvent({
      event_type,
      source: body.source ? String(body.source).slice(0, 120) : null,
      payload: body.payload && typeof body.payload === 'object' ? body.payload : {},
      contact: body.contact || {},
      occurred_at: body.occurred_at,
      idempotency_key,
      base_url: getBaseUrl(req),
      ip,
      userAgent,
      actor_type: auth.mode === 'internal' ? 'api_key' : 'system',
      actor_id: auth.mode || 'api'
    });

    if (!result.ok) return res.status(500).json({ ok: false, error: result.error || 'Internal error' });
    return res.status(200).json(result);
  } catch (e) {
    console.error('[events] error', e);
    return res.status(500).json({ ok: false, error: e.message || 'Internal error' });
  }
}
