import sgMail from '@sendgrid/mail';
import twilio from 'twilio';
import { isTwilioEnabled } from './_lib/flags.js';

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
      // Accept multiple shapes so UI + curl calls work reliably.
      // Historically some callers send {to}, others send {to_phone_e164}.
      const to = safeText(body.to || body.to_phone_e164 || body.to_phone || '', 40).trim();
      const message = safeText(body.message || body.text_body || '', 1600).trim();
      if (!to) return res.status(400).json({ ok: false, error: 'Missing to' });
      if (!message) return res.status(400).json({ ok: false, error: 'Missing message' });

      const accountSid = process.env.TWILIO_ACCOUNT_SID;
      const authToken = process.env.TWILIO_AUTH_TOKEN;
      const fromPhone = process.env.TWILIO_PHONE_NUMBER || process.env.TWILIO_FROM_NUMBER;
      const messagingServiceSid = process.env.TWILIO_MESSAGING_SERVICE_SID;
      const useTwilio = isTwilioEnabled(process.env);

      const baseUrl =
        process.env.PUBLIC_BASE_URL ||
        (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : null);
      const statusCallback = baseUrl ? `${String(baseUrl).replace(/\/$/, '')}/api/twilio-status` : null;

      if (!useTwilio || !accountSid || !authToken || (!fromPhone && !messagingServiceSid)) {
        return res.status(503).json({
          ok: false,
          channel: 'sms',
          sent: false,
          error: 'Twilio not configured; SMS was not sent',
          missing_env: [
            ...(useTwilio ? [] : ['USE_TWILIO=true (or TWILIO_ENABLED=true / SMS_ENABLED=true)']),
            ...(accountSid ? [] : ['TWILIO_ACCOUNT_SID']),
            ...(authToken ? [] : ['TWILIO_AUTH_TOKEN']),
            ...((fromPhone || messagingServiceSid) ? [] : ['TWILIO_PHONE_NUMBER (or TWILIO_MESSAGING_SERVICE_SID)'])
          ]
        });
      }

      const client = twilio(accountSid, authToken);
      const result = await client.messages.create({
        to,
        body: message,
        ...(messagingServiceSid ? { messagingServiceSid } : { from: fromPhone }),
        ...(statusCallback ? { statusCallback } : {})
      });

      return res.status(200).json({
        ok: true,
        channel: 'sms',
        provider: 'twilio',
        to,
        from: messagingServiceSid ? undefined : fromPhone,
        messaging_service_sid: messagingServiceSid || undefined,
        sid: result.sid,
        status: result.status
      });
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
    if (!apiKey) {
      return res.status(500).json({
        ok: false,
        error: 'SendGrid is not configured (missing SENDGRID_API_KEY)',
        missing_env: ['SENDGRID_API_KEY'],
        optional_env: ['SENDGRID_FROM_EMAIL', 'SENDGRID_ENABLED'],
        how_to_fix: [
          'Create a SendGrid API key in SendGrid: Settings → API Keys (Mail Send permission).',
          'Add it to your environment as SENDGRID_API_KEY (local: .env.local; prod: Vercel env vars).',
          'For local dev, you can also pull env vars from Vercel: `npm run env:pull`.'
        ],
        note: 'This API never returns or logs secret key values.'
      });
    }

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
