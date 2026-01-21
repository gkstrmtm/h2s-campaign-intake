import { applyCors } from './_lib/cors.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';
import { requireCrmDevAuth } from './_lib/auth.js';

function parseDate(value, fallback) {
  const d = value ? new Date(String(value)) : null;
  if (d && Number.isFinite(d.getTime())) return d;
  return fallback;
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'GET,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();

  const auth = requireCrmDevAuth(req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });

  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  const supabase = getSupabaseServiceClient();

  // Basic reporting for dashboards (MVP): counts by campaign + channel + status
  const from = parseDate(req.query?.from, new Date(Date.now() - 7 * 24 * 3600 * 1000));
  const to = parseDate(req.query?.to, new Date());

  const campaign_id = req.query?.campaign_id ? String(req.query.campaign_id).trim() : null;

  try {
    let q = supabase
      .from('crm_message_outbox')
      .select('campaign_id, channel, status, created_at')
      .gte('created_at', from.toISOString())
      .lte('created_at', to.toISOString())
      .limit(5000);

    if (campaign_id) q = q.eq('campaign_id', campaign_id);

    const { data, error } = await q;
    if (error) return res.status(500).json({ ok: false, error: error.message || 'Query failed' });

    const rows = data || [];

    const byCampaign = new Map();

    for (const r of rows) {
      const c = r.campaign_id || 'none';
      const key = `${c}|${r.channel || 'unknown'}|${r.status || 'unknown'}`;
      byCampaign.set(key, (byCampaign.get(key) || 0) + 1);
    }

    const metrics = Array.from(byCampaign.entries()).map(([k, count]) => {
      const [campaign_id2, channel, status] = k.split('|');
      return { campaign_id: campaign_id2 === 'none' ? null : campaign_id2, channel, status, count };
    });

    return res.status(200).json({ ok: true, from: from.toISOString(), to: to.toISOString(), metrics });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message || 'Internal error' });
  }
}
