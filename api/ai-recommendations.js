import { applyCors } from './_lib/cors.js';
import { requireCrmDevAuth } from './_lib/auth.js';
import { generateRecommendations } from './_lib/ai.js';

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'POST,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();

  const auth = requireCrmDevAuth(req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });

  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  const contact_id = String(req.body?.contact_id || '').trim();
  if (!contact_id) return res.status(400).json({ ok: false, error: 'Missing contact_id' });

  try {
    const result = await generateRecommendations({ contactId: contact_id });
    if (!result.ok) return res.status(404).json(result);
    return res.status(200).json(result);
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message || 'AI failed' });
  }
}
