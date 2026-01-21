import { applyCors } from './_lib/cors.js';

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'GET,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  return res.status(200).json({ ok: true, now: new Date().toISOString() });
}
