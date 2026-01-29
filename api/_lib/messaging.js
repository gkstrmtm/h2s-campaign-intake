import twilio from 'twilio';
import sgMail from '@sendgrid/mail';
import { isTwilioEnabled } from './flags.js';

export async function sendLeadSms({ to, message }) {
  const useTwilio = isTwilioEnabled(process.env);
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  const fromNumber = process.env.TWILIO_PHONE_NUMBER || process.env.TWILIO_FROM_NUMBER;
  const messagingServiceSid = process.env.TWILIO_MESSAGING_SERVICE_SID;

  if (!useTwilio) return { ok: false, skipped: true, reason: 'TWILIO_DISABLED' };

  if (!accountSid || !authToken || (!fromNumber && !messagingServiceSid)) {
    return {
      ok: false,
      skipped: true,
      reason: 'Missing Twilio env vars',
      required: ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_PHONE_NUMBER or TWILIO_MESSAGING_SERVICE_SID']
    };
  }

  const client = twilio(accountSid, authToken);
  const payload = {
    body: message,
    to
  };

  if (messagingServiceSid) payload.messagingServiceSid = messagingServiceSid;
  else payload.from = fromNumber;

  const result = await client.messages.create(payload);
  return { ok: true, sid: result.sid, status: result.status };
}

export async function sendLeadEmail({ to, subject, text }) {
  const enabled = process.env.SENDGRID_ENABLED !== 'false';
  const apiKey = process.env.SENDGRID_API_KEY;
  const fromEmail = process.env.SENDGRID_FROM_EMAIL || 'noreply@home2smart.com';
  const replyToEmail = process.env.SENDGRID_REPLY_TO_EMAIL || fromEmail;

  if (!enabled) {
    return { ok: false, skipped: true, reason: 'SENDGRID_ENABLED=false' };
  }

  if (!apiKey) {
    return {
      ok: false,
      skipped: true,
      reason: 'SendGrid not configured (missing SENDGRID_API_KEY)',
      required: ['SENDGRID_API_KEY', 'SENDGRID_FROM_EMAIL (optional)', 'SENDGRID_ENABLED (optional)']
    };
  }

  sgMail.setApiKey(apiKey);
  const [resp] = await sgMail.send({
    to,
    from: fromEmail,
    replyTo: replyToEmail,
    subject,
    text
  });

  return { ok: true, message_id: resp?.headers?.['x-message-id'] };
}
