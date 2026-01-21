import sgMail from '@sendgrid/mail';
import twilio from 'twilio';

import { applyCors } from './_lib/cors.js';
import { requireCrmDevAuth } from './_lib/auth.js';

function safeText(x, max = 8000) {
  const s = String(x == null ? '' : x);
  if (s.length <= max) return s;
  return s.slice(0, max);
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'POST,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  try {
    requireCrmDevAuth(req);

    const body = req.body || {};
    const channel = String(body.channel || '').toLowerCase();

    if (channel !== 'sms' && channel !== 'email') {
      return res.status(400).json({ ok: false, error: 'Invalid channel' });
    }

    if (channel === 'sms') {
      const to = safeText(body.to || '', 40).trim();
      const message = safeText(body.message || body.text_body || '', 1600).trim();
      if (!to) return res.status(400).json({ ok: false, error: 'Missing to' });
      if (!message) return res.status(400).json({ ok: false, error: 'Missing message' });

      const accountSid = process.env.TWILIO_ACCOUNT_SID;
      const authToken = process.env.TWILIO_AUTH_TOKEN;
      const fromPhone = process.env.TWILIO_PHONE_NUMBER || process.env.TWILIO_FROM_NUMBER;
      const useTwilio = (process.env.USE_TWILIO || '').toLowerCase() === 'true';

      if (!useTwilio || !accountSid || !authToken || !fromPhone) {
        return res.status(500).json({
          ok: false,
          error: 'Twilio is not configured for test SMS (USE_TWILIO, TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_PHONE_NUMBER)'
        });
      }

      const client = twilio(accountSid, authToken);
      const result = await client.messages.create({
        to,
        from: fromPhone,
        body: message
      });

      return res.status(200).json({ ok: true, channel: 'sms', provider: 'twilio', sid: result.sid, status: result.status });
    }

    // email
    const to_email = safeText(body.to_email || body.to || '', 320).trim();
    const subject = safeText(body.subject || 'Test email', 300).trim();
    const text_body = safeText(body.text_body || body.message || '', 8000).trim();
    const html_body = body.html_body == null ? null : safeText(body.html_body, 20000);

    if (!to_email) return res.status(400).json({ ok: false, error: 'Missing to_email' });
    if (!text_body && !html_body) return res.status(400).json({ ok: false, error: 'Missing body' });

    const emailEnabled = process.env.SENDGRID_ENABLED !== 'false';
    if (!emailEnabled) {
      return res.status(200).json({ ok: true, channel: 'email', queued: true, note: 'SENDGRID_ENABLED=false' });
    }

    const apiKey = process.env.SENDGRID_API_KEY;
    const fromEmail = process.env.SENDGRID_FROM_EMAIL || 'noreply@home2smart.com';
    if (!apiKey) return res.status(500).json({ ok: false, error: 'Missing SENDGRID_API_KEY' });

    sgMail.setApiKey(apiKey);

    await sgMail.send({
      to: to_email,
      from: fromEmail,
      subject,
      text: text_body || undefined,
      html: html_body || undefined
    });

    return res.status(200).json({ ok: true, channel: 'email', provider: 'sendgrid', to: to_email });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
}
