import crypto from 'crypto';
import { applyCors } from './_lib/cors.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';

const ALLOWED_INTENTS = new Set(['tv', 'wifi', 'cameras', 'doorbell', 'bundle_unsure']);

function normalizeIntentKey(v) {
  const k = String(v || '').trim().toLowerCase();
  return ALLOWED_INTENTS.has(k) ? k : null;
}

function safeParseJson(text) {
  if (!text) return null;
  try {
    const obj = typeof text === 'string' ? JSON.parse(text) : text;
    return obj && typeof obj === 'object' ? obj : null;
  } catch {
    return null;
  }
}

function dedupeItems(items, max = 10) {
  const out = [];
  const seen = new Set();
  for (const raw of items || []) {
    const t = String(raw || '').trim();
    if (!t) continue;
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
    if (out.length >= max) break;
  }
  return out;
}

function blendFallbackGuides(intents) {
  const list = (Array.isArray(intents) ? intents : []).map(normalizeIntentKey).filter(Boolean);
  const unique = Array.from(new Set(list));
  const chosen = unique.length ? unique : ['bundle_unsure'];

  const chunks = [];
  for (const i of chosen) {
    const g = fallbackGuide(i);
    const items = Array.isArray(g?.items) ? g.items : [];
    // Take top 3 per category to keep it short.
    chunks.push(...items.slice(0, 3));
  }

  const pretty = chosen.map((k) => {
    if (k === 'bundle_unsure') return 'bundle match';
    if (k === 'wifi') return 'Wi‑Fi';
    if (k === 'tv') return 'TV';
    if (k === 'cameras') return 'Cameras';
    if (k === 'doorbell') return 'Doorbell';
    return k;
  });

  const title = pretty.length > 1
    ? `Quick wins: ${pretty.join(' + ')}`
    : fallbackGuide(chosen[0]).title;

  return { title, items: dedupeItems(chunks, 10) };
}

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
        'Write down what’s failing and where. Two rooms that matter most, plus what you’re doing when it fails (Zoom, streaming, gaming, doorbell alerts).',
        'Find your router spot and take one photo of it. Include what it’s sitting near (TV, cabinet, window, corner). This one photo explains a lot.',
        'Grab your internet plan speed and a recent speed test screenshot. One is what you pay for, one is what you get. Both matter.',
        'Count your “always connected” devices. TVs, doorbells, cameras, consoles, tablets, laptops. This determines the right setup.',
        'Pick your priority. “Fast everywhere” or “reliable everywhere.” Most people think they mean the same thing, they don’t.',
        'If you want this handled clean, Home2Smart can build a setup that covers the rooms you actually use, then connect everything so it stays stable.'
      ]
    },
    tv: {
      title: 'TV setup quick wins (5 minutes)',
      items: [
        'Decide what you want the wall to look like after. Clean with hidden cables, clean with a raceway, or “I don’t care.” This choice changes the whole install.',
        'Take two photos. One of the wall straight-on, one showing the outlets below. That’s enough to plan it correctly.',
        'Confirm the TV size and what’s going with it. Soundbar, Apple TV, console, cable box. Those decide spacing and cable plan.',
        'Choose how you want it to move. Flat, tilt, or full-motion. Most regret comes from picking the wrong mount style for the room.',
        'Pick the viewing spot that matters. Couch position and main seat. That determines height and centering.',
        'If you want it to look like it belongs there, Home2Smart can mount it level, centered, and clean, with the cable plan handled so you do not redo anything later.'
      ]
    },
    cameras: {
      title: 'Camera placement blueprint (quick)',
      items: [
        'Decide the goal for each camera. Identify faces, watch vehicles, protect packages, or cover a gate. One camera cannot do all of it well.',
        'Make a quick list of entry points you actually use. Front door, driveway, back door, gate, garage. Those are your first wins.',
        'Choose your power preference. Wired, plug-in, battery, or solar. This determines where cameras should realistically go.',
        'Decide how you want alerts to feel. “Only important stuff” or “tell me everything.” This affects placement and settings.',
        'Take a simple property walk and note lighting. Dark corners, streetlights, porch lights. Night footage is where people get disappointed.',
        'If you want coverage that makes sense, Home2Smart can map the layout, choose spots that actually capture useful footage, and install it so the system works day and night.'
      ]
    },
    doorbell: {
      title: 'Doorbell camera quick setup (5 minutes)',
      items: [
        'Choose what you want it to catch. Faces first, packages second, street activity last. That priority determines angle and placement.',
        'Take one photo inside and one outside. Outside: your door area from a few steps back. Inside: your chime box if you have one.',
        'Decide how you want it to notify you. Phone only, chime only, both. This avoids the “why doesn’t it ring” frustration.',
        'Check Wi‑Fi at the door with your phone. If your phone struggles there, doorbell performance usually will too.',
        'Decide the package drop zone. Where drivers actually leave packages. That’s the view you need.',
        'If you want it reliable, Home2Smart can mount it for the right view, handle wiring and chime setup, and make sure alerts are fast and consistent.'
      ]
    },
    bundle_unsure: {
      title: 'Fast decision guide (bundle match)',
      items: [
        'If anything “smart” in your house is unreliable, start with Wi‑Fi. Doorbells and cameras are only as good as the network behind them.',
        'If you want immediate deterrence, start with doorbell + driveway coverage. That’s the fastest change in behavior and visibility.',
        'If you want real coverage, list your entry points and cover those first. Random camera placement is where money gets wasted.',
        'If you want the TV wall to look clean, decide the cable plan before anything else. That’s the difference between finished and messy.',
        'If you want one visit and no backtracking, choose a bundle that matches your goal. You’re paying to avoid trial and error.',
        'If you want the shortest path to “done,” Home2Smart can recommend the smallest setup that solves the problem, then install it clean.'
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
      .select('lead_id, first_name, intent, resume_token, funnel_state_json')
      .eq('resume_token', token)
      .single();

    if (leadErr || !lead) {
      return res.status(404).json({ ok: false, error: 'Not found' });
    }

    const primaryIntent = normalizeIntentKey(lead.intent) || 'bundle_unsure';

    const funnel = safeParseJson(lead.funnel_state_json);
    const funnelIntents = Array.isArray(funnel?.intents) ? funnel.intents : [];
    const intents = dedupeItems(
      [primaryIntent, ...funnelIntents.map(normalizeIntentKey).filter(Boolean)],
      8
    );

    const intent = primaryIntent;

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
        .in('pillar', Array.from(new Set([intent, ...(intents || []), 'all'])))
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
        const seed = `${lead.lead_id}|${(intents || []).join(',')}|${dayKey}`;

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
        lead: { first_name: lead.first_name || null, intent, intents },
        guide: { title, items: dedupeItems(items, 12) }
      });
    }

    const fb = (intents && intents.length > 1)
      ? blendFallbackGuides(intents)
      : fallbackGuide(intent);
    return res.status(200).json({
      ok: true,
      lead: { first_name: lead.first_name || null, intent, intents },
      guide: fb
    });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message || 'Internal error' });
  }
}
