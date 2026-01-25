import twilio from 'twilio';
import { applyCors } from './_lib/cors.js';
import { requireCrmDevAuth } from './_lib/auth.js';

function safeText(x, max = 200) {
  const s = String(x == null ? '' : x);
  if (s.length <= max) return s;
  return s.slice(0, max);
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'POST,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  const auth = requireCrmDevAuth(req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });

  try {
    const body = req.body || {};
    const messageSid = safeText(body.message_sid || body.sid || '', 80).trim();
    if (!messageSid) return res.status(400).json({ ok: false, error: 'Missing message_sid' });

    const accountSid = process.env.TWILIO_ACCOUNT_SID;
    const authToken = process.env.TWILIO_AUTH_TOKEN;

    if (!accountSid || !authToken) {
      return res.status(500).json({
        ok: false,
        error: 'Twilio not configured',
        missing_env: [
          ...(accountSid ? [] : ['TWILIO_ACCOUNT_SID']),
          ...(authToken ? [] : ['TWILIO_AUTH_TOKEN'])
        ]
      });
    }

    const client = twilio(accountSid, authToken);
    const msg = await client.messages(messageSid).fetch();

    return res.status(200).json({
      ok: true,
      message: {
        sid: msg.sid,
        status: msg.status,
        to: msg.to,
        from: msg.from,
        error_code: msg.errorCode || null,
        error_message: msg.errorMessage || null,
        date_created: msg.dateCreated,
        date_sent: msg.dateSent,
        num_segments: msg.numSegments,
        price: msg.price,
        price_unit: msg.priceUnit
      }
    });
  } catch (e) {
    return res.status(500).json({ ok: false, error: String(e?.message || e) });
  }
}
