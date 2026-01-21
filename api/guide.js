import crypto from 'crypto';
import { applyCors } from './_lib/cors.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';

function stableHashNumber(input) {
  try {
    const h = crypto.createHash('sha256').update(String(input)).digest();
    // Use first 6 bytes for a stable integer (0..2^48-1)
    return h.readUIntBE(0, 6);
  } catch {
    return Math.floor(Math.random() * 1_000_000);
  }
}

function getDayKeyUtc() {
  const d = new Date();
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function fallbackGuide(intentRaw) {
  const intent = String(intentRaw || '').toLowerCase();
  const guides = {
    wifi: {
      title: 'Wi‑Fi quick wins (10 minutes)',
      items: [
        'Reboot modem + router (unplug 30 seconds).',
        'Place the router higher and central (not in a cabinet).',
        'Separate 2.4GHz vs 5GHz names if devices keep dropping.',
        'Run a speed test near the router vs the farthest room.',
        'If the far room is < 30% of near-router speed, it’s time for mesh.'
      ]
    },
    tv: {
      title: 'TV setup quick wins (5 minutes)',
      items: [
        'Sit down, then mark eye level on the wall (most comfort problems are height).',
        'If glare is bad, rotate the mount angle before drilling anything permanent.',
        'Plan power + HDMI path first (avoid visible cables later).',
        'Use a surge protector rated for electronics (not a cheap strip).',
        'If studs don’t align with the mount, don’t “wing it” with drywall anchors.'
      ]
    },
    cameras: {
      title: 'Camera placement blueprint (quick)',
      items: [
        'Cover entry points first: front door, driveway, backyard gate.',
        'Mount 8–10 ft high to reduce tampering and keep faces visible.',
        'Aim across walk paths (side angle) instead of straight-on when possible.',
        'Avoid pointing directly at sunrise/sunset (you’ll get washout).',
        'Test night IR reflections before final mounting (eaves and soffits can glare).'
      ]
    },
    doorbell: {
      title: 'Doorbell camera quick setup (5 minutes)',
      items: [
        'Mount so you capture faces: 48–52 inches is a common starting point.',
        'Angle the camera slightly down if you’re getting too much sky.',
        'Verify chime compatibility and transformer voltage before you wire.',
        'Confirm Wi‑Fi signal at the door (weak signal = delayed alerts).',
        'Turn on motion zones to avoid constant street-trigger spam.'
      ]
    },
    bundle_unsure: {
      title: 'Fast decision guide (bundle match)',
      items: [
        'If Wi‑Fi is unreliable, fix that first (it affects everything else).',
        'If you want deterrence, start with doorbell + one driveway camera.',
        'If you want coverage, prioritize entry points before interior cameras.',
        'If you want a clean TV look, plan cable path + power before mounting.',
        'If you want it done right once, pick a bundle and book when ready.'
      ]
    }
  };

  return guides[intent] || guides.bundle_unsure;
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'GET,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  const token = String(req.query?.token || '').trim();
  if (!token) return res.status(400).json({ ok: false, error: 'Missing token' });

  const supabase = getSupabaseServiceClient();

  try {
    const { data: lead, error: leadErr } = await supabase
      .from('leads')
      .select('lead_id, first_name, intent, resume_token')
      .eq('resume_token', token)
      .single();

    if (leadErr || !lead) {
      return res.status(404).json({ ok: false, error: 'Not found' });
    }

    const intent = String(lead.intent || '').toLowerCase() || 'bundle_unsure';

    // Attempt dynamic selection from DB-backed resource pool.
    // If schema isn’t installed yet, fall back to hardcoded guides.
    let selected = null;
    try {
      const { data: deliveries } = await supabase
        .from('lead_resource_deliveries')
        .select('resource_id')
        .eq('lead_id', lead.lead_id);

      const seen = new Set((deliveries || []).map(d => d.resource_id));

      const { data: resources, error: resErr } = await supabase
        .from('resources')
        .select('resource_id, title, content_json, pillar, priority, status')
        .in('pillar', [intent, 'all'])
        .eq('status', 'active')
        .limit(100);

      if (resErr) throw resErr;

      const candidates = (resources || [])
        .filter(r => r && r.resource_id)
        .map(r => ({
          ...r,
          priority: Number.isFinite(Number(r.priority)) ? Number(r.priority) : 0
        }));

      // Prefer unseen. If all have been seen, allow repeats.
      const unseen = candidates.filter(r => !seen.has(r.resource_id));
      const pool = unseen.length ? unseen : candidates;

      if (pool.length) {
        const dayKey = getDayKeyUtc();
        const seed = `${lead.lead_id}|${intent}|${dayKey}`;

        // Sort by priority desc, then a stable per-day hash.
        pool.sort((a, b) => {
          if (b.priority !== a.priority) return b.priority - a.priority;
          const ha = stableHashNumber(`${seed}|${a.resource_id}`);
          const hb = stableHashNumber(`${seed}|${b.resource_id}`);
          return ha - hb;
        });

        selected = pool[0];

        // Best-effort delivery logging (non-blocking).
        try {
          const delivery = {
            delivery_id: crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2),
            lead_id: lead.lead_id,
            resource_id: selected.resource_id,
            channel: 'web',
            delivered_at: new Date().toISOString(),
            intent
          };

          await supabase
            .from('lead_resource_deliveries')
            .upsert(delivery, { onConflict: 'lead_id,resource_id,channel' });
        } catch {}
      }
    } catch {
      // Ignore and fall back.
      selected = null;
    }

    if (selected && selected.content_json && typeof selected.content_json === 'object') {
      const title = String(selected.title || 'Your quick checklist').trim() || 'Your quick checklist';
      const items = Array.isArray(selected.content_json.items) ? selected.content_json.items : [];
      return res.status(200).json({
        ok: true,
        lead: { first_name: lead.first_name || null, intent },
        guide: { title, items }
      });
    }

    const fb = fallbackGuide(intent);
    return res.status(200).json({
      ok: true,
      lead: { first_name: lead.first_name || null, intent },
      guide: fb
    });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message || 'Internal error' });
  }
}
